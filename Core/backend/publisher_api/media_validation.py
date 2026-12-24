
from PIL import Image, UnidentifiedImageError
from rest_framework import serializers


MAX_MEDIA_BYTES = 2 * 1024 * 1024 * 1024
MAX_IMAGE_PIXELS = 80_000_000
VIDEO_FORMATS = {
    'mp4': 'video/mp4',
    'webm': 'video/webm',
}
IMAGE_FORMATS = {
    'JPEG': 'image/jpeg',
    'PNG': 'image/png',
    'WEBP': 'image/webp',
}
MAX_VIDEO_DIMENSION = 100_000


def classify_media_aspect(width, height):
    if width <= 0 or height <= 0:
        return None
    ratio = width / height
    expected = {'square': 1, 'portrait': 9 / 16, 'landscape': 16 / 9}
    aspect, error = min(
        ((name, abs(ratio - target) / target) for name, target in expected.items()),
        key=lambda item: item[1],
    )
    return aspect if error <= 0.08 else None


def has_portrait_thumbnail_for_landscape_video(video_aspect, thumbnail_aspect):
    return video_aspect == 'landscape' and thumbnail_aspect == 'portrait'


def _read_header(upload, size=16):
    position = upload.tell()
    try:
        upload.seek(0)
        return upload.read(size)
    finally:
        upload.seek(position)


def _iter_mp4_boxes(upload, start, end):
    position = start
    seen = 0
    while position + 8 <= end and seen < 100_000:
        upload.seek(position)
        header = upload.read(8)
        if len(header) != 8:
            return
        size = int.from_bytes(header[:4], 'big')
        box_type = header[4:8]
        header_size = 8
        if size == 1:
            extended = upload.read(8)
            if len(extended) != 8:
                return
            size = int.from_bytes(extended, 'big')
            header_size = 16
        elif size == 0:
            size = end - position
        if size < header_size or position + size > end:
            return
        payload_start = position + header_size
        box_end = position + size
        yield box_type, payload_start, box_end
        position = box_end
        seen += 1


def _mp4_dimensions(upload):
    for box_type, payload_start, box_end in _iter_mp4_boxes(upload, 0, upload.size):
        if box_type != b'moov':
            continue
        for child_type, child_start, child_end in _iter_mp4_boxes(upload, payload_start, box_end):
            if child_type != b'trak':
                continue
            track_header = None
            has_video_handler = False
            for track_type, track_start, track_end in _iter_mp4_boxes(upload, child_start, child_end):
                if track_type == b'tkhd':
                    upload.seek(track_start)
                    track_header = upload.read(min(track_end - track_start, 96))
                elif track_type == b'mdia':
                    for media_type, media_start, media_end in _iter_mp4_boxes(upload, track_start, track_end):
                        if media_type == b'hdlr' and media_end - media_start >= 12:
                            upload.seek(media_start + 8)
                            has_video_handler = upload.read(4) == b'vide'
            if not track_header or not has_video_handler:
                continue
            version = track_header[0]
            width_offset = 76 if version == 0 else 88 if version == 1 else None
            if width_offset is None or len(track_header) < width_offset + 8:
                continue
            width = int.from_bytes(track_header[width_offset:width_offset + 4], 'big') >> 16
            height = int.from_bytes(track_header[width_offset + 4:width_offset + 8], 'big') >> 16
            if 0 < width <= MAX_VIDEO_DIMENSION and 0 < height <= MAX_VIDEO_DIMENSION:
                return width, height
    return None


def _read_ebml_vint(upload, position, end, *, element_id=False):
    if position >= end:
        return None
    upload.seek(position)
    first = upload.read(1)
    if not first or first == b'\x00':
        return None
    value = first[0]
    marker = 0x80
    length = 1
    while length <= 8 and not value & marker:
        marker >>= 1
        length += 1
    if length > (4 if element_id else 8) or position + length > end:
        return None
    raw = bytearray(first)
    if length > 1:
        rest = upload.read(length - 1)
        if len(rest) != length - 1:
            return None
        raw.extend(rest)
    number = int.from_bytes(raw, 'big')
    if not element_id:
        number &= (1 << (7 * length)) - 1
    return number, length


def _iter_ebml_elements(upload, start, end):
    position = start
    seen = 0
    while position < end and seen < 100_000:
        id_result = _read_ebml_vint(upload, position, end, element_id=True)
        if id_result is None:
            return
        element_id, id_length = id_result
        size_result = _read_ebml_vint(upload, position + id_length, end)
        if size_result is None:
            return
        size, size_length = size_result
        size_bits = 7 * size_length
        if size == (1 << size_bits) - 1:
            size = end - (position + id_length + size_length)
        payload_start = position + id_length + size_length
        payload_end = payload_start + size
        if payload_end > end:
            return
        yield element_id, payload_start, payload_end
        position = payload_end
        seen += 1


def _ebml_uint(upload, start, end):
    size = end - start
    if size < 1 or size > 8:
        return None
    upload.seek(start)
    value = upload.read(size)
    return int.from_bytes(value, 'big') if len(value) == size else None


def _webm_dimensions(upload):
    for element_id, start, end in _iter_ebml_elements(upload, 0, upload.size):
        if element_id != 0x18538067:
            continue
        for segment_id, segment_start, segment_end in _iter_ebml_elements(upload, start, end):
            if segment_id != 0x1654AE6B:
                continue
            for track_id, track_start, track_end in _iter_ebml_elements(upload, segment_start, segment_end):
                if track_id != 0xAE:
                    continue
                for entry_id, entry_start, entry_end in _iter_ebml_elements(upload, track_start, track_end):
                    if entry_id != 0xE0:
                        continue
                    dimensions = {}
                    for video_id, video_start, video_end in _iter_ebml_elements(upload, entry_start, entry_end):
                        if video_id in (0xB0, 0xBA):
                            dimensions[video_id] = _ebml_uint(upload, video_start, video_end)
                    width, height = dimensions.get(0xB0), dimensions.get(0xBA)
                    if (width and height and width <= MAX_VIDEO_DIMENSION
                            and height <= MAX_VIDEO_DIMENSION):
                        return width, height
    return None


def validate_video_upload(upload):
    if not upload.size or upload.size > MAX_MEDIA_BYTES:
        raise serializers.ValidationError('Video files must be non-empty and smaller than 2 GB.')
    header = _read_header(upload)
    if len(header) >= 8 and header[4:8] == b'ftyp':
        detected_type, dimensions = VIDEO_FORMATS['mp4'], _mp4_dimensions(upload)
    elif header.startswith(b'\x1a\x45\xdf\xa3'):
        detected_type, dimensions = VIDEO_FORMATS['webm'], _webm_dimensions(upload)
    else:
        raise serializers.ValidationError('The uploaded file is not a supported MP4/MOV/M4V or WebM video.')
    if not dimensions:
        raise serializers.ValidationError('The video container is valid, but its dimensions could not be verified.')
    return detected_type, *dimensions


def validate_image_upload(upload):
    if not upload.size or upload.size > MAX_MEDIA_BYTES:
        raise serializers.ValidationError('Image files must be non-empty and smaller than 2 GB.')
    try:
        upload.seek(0)
        with Image.open(upload) as image:
            image_format = image.format
            width, height = image.size
            if image_format not in IMAGE_FORMATS:
                raise serializers.ValidationError('Choose a JPEG, PNG, or WebP image.')
            if width <= 0 or height <= 0 or width * height > MAX_IMAGE_PIXELS:
                raise serializers.ValidationError('The thumbnail dimensions are invalid or too large.')
            image.verify()
    except (Image.DecompressionBombError, UnidentifiedImageError, OSError, ValueError) as error:
        raise serializers.ValidationError('The uploaded thumbnail is not a valid image.') from error
    finally:
        upload.seek(0)
    return width, height, IMAGE_FORMATS[image_format]
