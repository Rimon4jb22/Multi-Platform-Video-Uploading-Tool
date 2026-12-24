import React from 'react';
import { useApp } from '../../context/AppContext';
import { Menu, Sun, Moon, Plus } from 'lucide-react';

interface TopbarProps {
  onToggleSidebar: () => void;
  onNewPost?: () => void;
}

export const Topbar: React.FC<TopbarProps> = ({ onToggleSidebar, onNewPost }) => {
  const { activePage, setActivePage, isDark, toggleTheme, setEditingDraft, setPendingCalendarSchedule } = useApp();

  const pageTitles: Record<string, string> = {
    overview: 'Overview',
    library: 'Content Publishing Log',
    create: 'Create & Queue Video',
    'bulk-upload': 'Bulk Video Upload Studio',
    calendar: 'Publishing Calendar',
    analytics: 'Performance & Analytics',
    assets: 'Connected Social Assets',
    team: 'Team & Asset Permissions',
    settings: 'Workspace Settings'
  };

  const handleNewPost = () => {
    setEditingDraft(null);
    setPendingCalendarSchedule(null);
    setActivePage('create');
    onNewPost?.();
  };

  return (
    <header className="h-16 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 md:px-8 flex items-center justify-between gap-6 shrink-0 sticky top-0 z-30 print:hidden">
      
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          onClick={onToggleSidebar}
          className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors flex items-center justify-center shrink-0 cursor-pointer"
          title="Toggle sidebar (Reveal / Hide)"
          aria-label="Toggle sidebar"
        >
          <Menu className="w-5 h-5" />
        </button>

        <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 truncate">
          <span className="hidden sm:inline">Workspace</span>
          <span className="hidden sm:inline text-slate-300 dark:text-slate-600">/</span>
          <span className="font-semibold text-slate-900 dark:text-white truncate">
            {pageTitles[activePage] || activePage}
          </span>
        </nav>
      </div>

      
      <div className="hidden md:flex items-center gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-900/60 font-semibold text-[11px]">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
          <span>Local workspace active</span>
        </span>
      </div>

      
      <div className="flex items-center gap-3 shrink-0">
        <button
          onClick={() => {
            toggleTheme();
          }}
          title={isDark ? 'Switch to Light mode' : 'Switch to Dark mode'}
          className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer"
          aria-label="Toggle light/dark theme"
        >
          {isDark ? (
            <>
              <Sun className="w-4 h-4 text-amber-400 transition-transform duration-200 hover:rotate-45" />
              <span className="hidden sm:inline text-xs font-medium text-slate-300">Light</span>
            </>
          ) : (
            <>
              <Moon className="w-4 h-4 text-indigo-500 transition-transform duration-200 hover:-rotate-12" />
              <span className="hidden sm:inline text-xs font-medium text-slate-600">Dark</span>
            </>
          )}
        </button>

        <button
          onClick={handleNewPost}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 rounded-lg shadow-xs transition-colors whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
          <span>New Post</span>
        </button>
      </div>
    </header>
  );
};
