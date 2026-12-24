import React from 'react';
import { useApp } from '../../context/AppContext';
import { canAccessPage } from '../../lib/rbac';
import {
  LayoutDashboard,
  Layers,
  PlusCircle,
  Calendar,
  BarChart3,
  Share2,
  Users,
  Settings,
  LogOut,
  Radio,
  FolderUp
} from 'lucide-react';

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({ isOpen, onClose }) => {
  const {
    activePage,
    setActivePage,
    currentUser,
    settings,
    appVersion,
    appBuild,
    workerQueueActiveCount,
    logout
  } = useApp();

  const navItems = [
    {
      group: 'Workspace',
      items: [
        { id: 'overview', label: 'Overview', icon: LayoutDashboard },
        {
          id: 'library',
          label: 'Content Publishing Log',
          icon: Layers,
          badge: workerQueueActiveCount > 0 ? workerQueueActiveCount : undefined
        },
        { id: 'create', label: 'Create & Queue Video', icon: PlusCircle },
        { id: 'bulk-upload', label: 'Bulk Video Studio', icon: FolderUp },
        { id: 'calendar', label: 'Publishing calendar', icon: Calendar }
      ]
    },
    {
      group: 'Insights',
      items: [
        { id: 'analytics', label: 'Analytics', icon: BarChart3 },
        { id: 'assets', label: 'Social assets', icon: Share2 }
      ]
    },
    {
      group: 'Administration',
      items: [
        { id: 'team', label: 'Team & permissions', icon: Users },
        { id: 'settings', label: 'Settings', icon: Settings }
      ]
    }
  ];

  return (
    <>
      
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-xs lg:hidden print:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      <aside
        aria-hidden={!isOpen}
        className={`fixed inset-y-0 left-0 z-50 bg-white dark:bg-slate-900 flex flex-col h-full shrink-0 transition-all duration-200 ease-in-out lg:relative print:hidden ${
          isOpen
            ? 'w-64 translate-x-0 border-r border-slate-200/80 dark:border-slate-800 opacity-100'
            : '-translate-x-full lg:translate-x-0 lg:w-0 lg:overflow-hidden lg:border-r-0 lg:p-0 lg:opacity-0 pointer-events-none'
        }`}
      >
        
        <div className="h-16 flex items-center justify-between px-5 border-b border-slate-100 dark:border-slate-800/80 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-indigo-700 text-white flex items-center justify-center shadow-xs">
              <Radio className="w-4 h-4 stroke-[2.5]" />
            </div>
            <div className="min-w-0">
              <div
                title={settings.workspaceName?.trim() || 'MPVUT'}
                className="font-extrabold text-sm tracking-tight text-slate-900 dark:text-white leading-none truncate max-w-[130px]"
              >
                {settings.workspaceName?.trim() || 'MPVUT'}
              </div>
              <span className="text-[10px] font-medium text-slate-400 dark:text-slate-500">
                Workspace
              </span>
            </div>
          </div>
          <span
            title={`Build ${appBuild}`}
            className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 border border-indigo-200/60 dark:border-indigo-900/40"
          >
            {appVersion}
          </span>
        </div>

        
        <div className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
          {navItems
            .map(group => ({
              ...group,
              items: group.items.filter(item => canAccessPage(currentUser?.role, item.id))
            }))
            .filter(group => group.items.length > 0)
            .map(group => (
            <div key={group.group}>
              <div className="px-3 mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                {group.group}
              </div>
              <div className="space-y-1">
                {group.items.map(item => {
                  const Icon = item.icon;
                  const isActive = activePage === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        setActivePage(item.id);
                        if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                          onClose();
                        }
                      }}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-300 font-semibold shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 truncate">
                        <Icon
                          className={`w-4 h-4 shrink-0 ${
                            isActive
                              ? 'text-indigo-600 dark:text-indigo-400'
                              : 'text-slate-400 dark:text-slate-500'
                          }`}
                        />
                        <span className="truncate">{item.label}</span>
                      </div>
                      {item.badge !== undefined && (
                        <span className="px-1.5 py-0.2 text-[10px] font-mono font-bold rounded-full bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        
        <div className="p-3.5 border-t border-slate-100 dark:border-slate-800/80 shrink-0">
          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60 flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-indigo-500 to-purple-600 text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-2xs">
              {currentUser.avatar || currentUser.name.slice(0, 2).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <strong className="font-bold text-xs text-slate-900 dark:text-slate-100 truncate block">
                {currentUser.name}
              </strong>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="text-[10px] uppercase font-bold text-indigo-600 dark:text-indigo-400 tracking-wider">
                  {currentUser.role}
                </span>
              </div>
            </div>
            <button
              onClick={() => logout()}
              title="Log out of workspace"
              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer shrink-0"
              aria-label="Log out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
};
