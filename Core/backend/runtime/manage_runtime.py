
from __future__ import annotations

import argparse
import hashlib
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path


CORE_ROOT = Path(__file__).resolve().parents[2]
PROJECT_ROOT = Path(os.environ.get("SMPMT_PROJECT_ROOT", CORE_ROOT.parent.parent.parent)).resolve()
SUPPORT_ROOT = Path(os.environ.get("SMPMT_SUPPORT_ROOT", PROJECT_ROOT / "Support")).resolve()
BIN_DIR = SUPPORT_ROOT / "Bin"
FFMPEG_RUNTIME = BIN_DIR / "ffmpeg-runtime"
RUNTIME_LOCK = Path(__file__).with_name("runtime-requirements.lock")
IMAGEIO_FFMPEG_VERSION = "0.8.2"
CLOUDFLARED_VERSION = "2026.11.2"
CLOUDFLARED_RELEASE = (
    f"https://github.com/cloudflare/cloudflared/releases/download/{CLOUDFLARED_VERSION}"
)

CLOUDFLARED_ASSETS = {
    ("Windows", "amd64"): (
        "cloudflared-windows-amd64.exe",
        "555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113",
    ),
    ("Windows", "386"): (
        "cloudflared-windows-386.exe",
        "272154d4b8a83a2a9bd55502ab27e721838c42772396751eb5a5fc4739c9f23a",
    ),
    ("Linux", "amd64"): (
        "cloudflared-linux-amd64",
        "56f13335143ec0e22772963290683a84a04114a35ec64cbc794a4d39ff9bb8cf",
    ),
    ("Linux", "arm64"): (
        "cloudflared-linux-arm64",
        "04a7b7f08bce85d56b26ffe1fdbfbb21a074495a363d16f0783c40e25b5c5281",
    ),
    ("Linux", "armhf"): (
        "cloudflared-linux-armhf",
        "ab8dda127892266ef25d9787ea43be2314832204e2e32272901ae36010454684",
    ),
    ("Linux", "386"): (
        "cloudflared-linux-386",
        "6bfb8ee3731194223d9a07f4a70f52c203525db5cccccbd55647a0d3c01641b1",
    ),
    ("Darwin", "amd64"): (
        "cloudflared-darwin-amd64.tgz",
        "870dc2094f98befdd993c455234562be4eee51f8fca6e2e356df4579fa7e6766",
    ),
    ("Darwin", "arm64"): (
        "cloudflared-darwin-arm64.tgz",
        "8654fbdc9057f3e13e95f7892f417f8643113bee1b91ee2388fd0acb05210d55",
    ),
}


def _inside(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except (OSError, ValueError):
        return False


def _ensure_bin_dir() -> None:
    if BIN_DIR.is_symlink():
        raise RuntimeError(f"Refusing to use linked runtime directory: {BIN_DIR}")
    BIN_DIR.mkdir(parents=True, exist_ok=True)


def _run_text(executable: str | Path, *args: str, timeout: int = 30) -> str:
    result = subprocess.run(
        [str(executable), *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )
    if result.returncode:
        raise RuntimeError(f"{Path(executable).name} exited with code {result.returncode}.")
    return result.stdout


def _ffmpeg_is_usable(executable: str | Path) -> bool:
    try:
        _run_text(executable, "-version")
        encoders = _run_text(executable, "-hide_banner", "-encoders")
        return "libx264" in encoders
    except (OSError, RuntimeError, subprocess.SubprocessError):
        return False


def _python_bundled_ffmpeg(runtime_dir: Path) -> Path | None:
    if not runtime_dir.is_dir() or runtime_dir.is_symlink():
        return None
    script = (
        "import imageio_ffmpeg; "
        "print(imageio_ffmpeg.get_ffmpeg_exe())"
    )
    env = os.environ.copy()
    env.pop("IMAGEIO_FFMPEG_EXE", None)
    env["PYTHONPATH"] = str(runtime_dir) + os.pathsep + env.get("PYTHONPATH", "")
    try:
        result = subprocess.run(
            [sys.executable, "-c", script],
            cwd=str(PROJECT_ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode:
        return None
    candidate = Path(result.stdout.strip())
    if not candidate.is_file() or not _inside(candidate, runtime_dir):
        return None
    return candidate


def _remove_legacy_ffmpeg_bins() -> None:
    for name in ("ffmpeg.exe", "ffprobe.exe", "ffmpeg", "ffprobe"):
        path = BIN_DIR / name
        if path.is_symlink():
            raise RuntimeError(f"Refusing to remove linked runtime file: {path}")
        if path.is_file():
            path.unlink()
        elif path.exists():
            raise RuntimeError(f"Expected a runtime file, found another path type: {path}")


def _install_ffmpeg() -> str:
    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg and _ffmpeg_is_usable(system_ffmpeg):
        if FFMPEG_RUNTIME.exists() or FFMPEG_RUNTIME.is_symlink():
            if FFMPEG_RUNTIME.is_symlink() or not _inside(FFMPEG_RUNTIME, BIN_DIR):
                raise RuntimeError(f"Refusing to remove unsafe FFmpeg runtime path: {FFMPEG_RUNTIME}")
            shutil.rmtree(FFMPEG_RUNTIME)
        _remove_legacy_ffmpeg_bins()
        print(f"[RUNTIME] Using system FFmpeg (libx264): {system_ffmpeg}")
        return "system"

    _ensure_bin_dir()
    existing = _python_bundled_ffmpeg(FFMPEG_RUNTIME)
    if existing and _ffmpeg_is_usable(existing):
        _remove_legacy_ffmpeg_bins()
        print(f"[RUNTIME] Using project-local FFmpeg {IMAGEIO_FFMPEG_VERSION}: {existing}")
        return "project-local"

    stage = Path(tempfile.mkdtemp(prefix=".ffmpeg-runtime-stage-", dir=str(BIN_DIR)))
    try:
        command = [
            sys.executable,
            "-m",
            "pip",
            "install",
            "--disable-pip-version-check",
            "--no-warn-script-location",
            "--only-binary=:all:",
            "--require-hashes",
            "--no-deps",
            "--target",
            str(stage),
            "-r",
            str(RUNTIME_LOCK),
        ]
        subprocess.run(command, cwd=str(PROJECT_ROOT), check=True)
        bundled = _python_bundled_ffmpeg(stage)
        if not bundled or not _ffmpeg_is_usable(bundled):
            raise RuntimeError(
                "The downloaded FFmpeg binary is missing or does not include the libx264 encoder."
            )

        if FFMPEG_RUNTIME.exists() or FFMPEG_RUNTIME.is_symlink():
            if FFMPEG_RUNTIME.is_symlink() or not _inside(FFMPEG_RUNTIME, BIN_DIR):
                raise RuntimeError(f"Refusing to replace unsafe FFmpeg runtime path: {FFMPEG_RUNTIME}")
            shutil.rmtree(FFMPEG_RUNTIME)
        relative_binary = bundled.relative_to(stage)
        os.replace(stage, FFMPEG_RUNTIME)
        _remove_legacy_ffmpeg_bins()
        print(f"[RUNTIME] Installed project-local FFmpeg {IMAGEIO_FFMPEG_VERSION}: {FFMPEG_RUNTIME / relative_binary}")
        return "project-local"
    except Exception:
        if stage.exists() and not stage.is_symlink():
            shutil.rmtree(stage, ignore_errors=True)
        raise


def _cloudflared_asset() -> tuple[str, str]:
    system = platform.system()
    machine = platform.machine().lower()
    if machine in ("x86_64", "x64", "amd64"):
        arch = "amd64"
    elif machine in ("aarch64", "arm64"):
        arch = "arm64"
    elif machine in ("i386", "i486", "i586", "i686", "x86"):
        arch = "386"
    elif machine in ("armv7l", "armv6l"):
        arch = "armhf"
    else:
        raise RuntimeError(f"No pinned cloudflared runtime is available for {system}/{machine}.")
    try:
        return CLOUDFLARED_ASSETS[(system, arch)]
    except KeyError as exc:
        raise RuntimeError(f"No pinned cloudflared runtime is available for {system}/{machine}.") from exc


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _download(url: str, destination: Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "SMPMT-Runtime-Installer/1.0"})
    with urllib.request.urlopen(request, timeout=90) as response, destination.open("wb") as output:
        shutil.copyfileobj(response, output, length=1024 * 1024)
    if not destination.is_file() or destination.stat().st_size == 0:
        raise RuntimeError("The runtime download was empty.")


def _cloudflared_target() -> Path:
    return BIN_DIR / ("cloudflared.exe" if os.name == "nt" else "cloudflared")


def _cloudflared_works(executable: str | Path, expected_version: str | None = None) -> bool:
    try:
        output = _run_text(executable, "--version")
    except (OSError, RuntimeError, subprocess.SubprocessError):
        return False
    return expected_version is None or expected_version in output


def _install_cloudflared() -> str:
    system_binary = shutil.which("cloudflared")
    if system_binary and _cloudflared_works(system_binary):
        target = _cloudflared_target()
        if target.exists() or target.is_symlink():
            if target.is_symlink() or not _inside(target, BIN_DIR):
                raise RuntimeError(f"Refusing to remove unsafe cloudflared path: {target}")
            target.unlink()
        print(f"[RUNTIME] Using system cloudflared: {system_binary}")
        return "system"

    _ensure_bin_dir()
    target = _cloudflared_target()
    if target.is_symlink():
        raise RuntimeError(f"Refusing to replace unsafe cloudflared path: {target}")
    if target.is_file() and not target.is_symlink() and _cloudflared_works(target, CLOUDFLARED_VERSION):
        print(f"[RUNTIME] Using project-local cloudflared {CLOUDFLARED_VERSION}: {target}")
        return "project-local"

    asset_name, expected_hash = _cloudflared_asset()
    stage_dir = Path(tempfile.mkdtemp(prefix=".cloudflared-stage-", dir=str(BIN_DIR)))
    archive = stage_dir / asset_name
    staged_executable = stage_dir / ("cloudflared.exe" if os.name == "nt" else "cloudflared")
    try:
        _download(f"{CLOUDFLARED_RELEASE}/{asset_name}", archive)
        actual_hash = _sha256(archive)
        if actual_hash.lower() != expected_hash:
            raise RuntimeError(f"Cloudflared SHA-256 mismatch for {asset_name}.")

        if asset_name.endswith(".tgz"):
            with tarfile.open(archive, "r:gz") as package:
                members = [m for m in package.getmembers() if Path(m.name).name == "cloudflared"]
                if len(members) != 1 or not members[0].isfile():
                    raise RuntimeError("Cloudflared archive did not contain one regular executable.")
                source = package.extractfile(members[0])
                if source is None:
                    raise RuntimeError("Could not read cloudflared from its archive.")
                with source, staged_executable.open("wb") as output:
                    shutil.copyfileobj(source, output, length=1024 * 1024)
        else:
            os.replace(archive, staged_executable)

        if os.name != "nt":
            staged_executable.chmod(0o755)
        if not _cloudflared_works(staged_executable, CLOUDFLARED_VERSION):
            raise RuntimeError("Downloaded cloudflared failed its version check.")

        if target.exists() or target.is_symlink():
            if target.is_symlink() or not _inside(target, BIN_DIR):
                raise RuntimeError(f"Refusing to replace unsafe cloudflared path: {target}")
            target.unlink()
        os.replace(staged_executable, target)
        print(f"[RUNTIME] Installed project-local cloudflared {CLOUDFLARED_VERSION}: {target}")
        return "project-local"
    finally:
        if stage_dir.exists() and not stage_dir.is_symlink():
            shutil.rmtree(stage_dir, ignore_errors=True)


def plan() -> int:
    system_ffmpeg = shutil.which("ffmpeg")
    system_cloudflared = shutil.which("cloudflared")
    print(f"Platform: {platform.system()} {platform.machine()}")
    print(
        "FFmpeg: "
        + (f"system ({system_ffmpeg}, libx264 available)" if system_ffmpeg and _ffmpeg_is_usable(system_ffmpeg)
           else "local pinned wheel required")
    )
    print(
        "Cloudflared: "
        + (f"system ({system_cloudflared})" if system_cloudflared and _cloudflared_works(system_cloudflared)
           else f"local pinned {CLOUDFLARED_VERSION} binary required")
    )
    return 0


def install() -> int:
    _ensure_bin_dir()
    ffmpeg_source = _install_ffmpeg()
    cloudflared_source = _install_cloudflared()
    print(f"[RUNTIME] Setup complete (FFmpeg: {ffmpeg_source}; cloudflared: {cloudflared_source}).")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("install", "plan"))
    args = parser.parse_args()
    try:
        return install() if args.command == "install" else plan()
    except Exception as exc:
        print(f"[RUNTIME ERROR] {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
