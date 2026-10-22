import React, { useState, useEffect, lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useNavigate, useLocation, useMatch } from 'react-router-dom';
import { Sidebar } from './components/layout/Sidebar';
import { Navbar } from './components/layout/Navbar';
import { RightWidgetSidebar } from './components/layout/RightWidgetSidebar';
import { RightQuickDock } from './components/layout/RightQuickDock';
import { CreateDealModal } from './components/modals/CreateDealModal';
import { QRConnectModal } from './components/modals/QRConnectModal';
import { LoginPage } from './components/auth/LoginPage';
import { CallModal } from './components/telephony/CallModal';
import { useAuth } from './context/AuthContext';
import { api, socket } from './services/api';
import { Pipeline, Deal } from './types';
import { Kanban, MessageSquare, Globe2, CheckSquare, Menu, Users } from 'lucide-react';
import { triggerNativePush } from './utils/webPush';

// Code-Splitting: Lazy load ALL heavy page-level modules for fast initial paint
const KanbanBoard = lazy(() => import('./components/kanban/KanbanBoard').then(m => ({ default: m.KanbanBoard })));
const UnifiedInbox = lazy(() => import('./components/inbox/UnifiedInbox').then(m => ({ default: m.UnifiedInbox })));
const ContactsView = lazy(() => import('./components/contacts/ContactsView').then(m => ({ default: m.ContactsView })));
const TasksView = lazy(() => import('./components/tasks/TasksView').then(m => ({ default: m.TasksView })));

// Code-Splitting: Lazy load heavy modules for fast initial paint (<150KB)
const LiveFeedView = lazy(() => import('./components/feed/LiveFeedView').then(m => ({ default: m.LiveFeedView })));
const AnalyticsView = lazy(() => import('./components/analytics/AnalyticsView').then(m => ({ default: m.AnalyticsView })));
const AutomationView = lazy(() => import('./components/automation/AutomationView').then(m => ({ default: m.AutomationView })));
const CandidatesView = lazy(() => import('./components/recruiting/CandidatesView').then(m => ({ default: m.CandidatesView })));
const IntegrationsView = lazy(() => import('./components/integrations/IntegrationsView').then(m => ({ default: m.IntegrationsView })));
import { ErrorBoundary } from './components/common/ErrorBoundary';
const DealDetailModal = lazy(() => import('./components/deal-modal/DealDetailModal').then(m => ({ default: m.DealDetailModal })));
const AdminPanelModal = lazy(() => import('./components/admin/AdminPanelModal').then(m => ({ default: m.AdminPanelModal })));
const UserSwitcherModal = lazy(() => import('./components/modals/UserSwitcherModal').then(m => ({ default: m.UserSwitcherModal })));
const RecruitingCalculatorModal = lazy(() => import('./components/recruiting/RecruitingCalculatorModal').then(m => ({ default: m.RecruitingCalculatorModal })));
const ObjectionsCheatSheetModal = lazy(() => import('./components/recruiting/ObjectionsCheatSheetModal').then(m => ({ default: m.ObjectionsCheatSheetModal })));
const EmployeeProfileModal = lazy(() => import('./components/modals/EmployeeProfileModal').then(m => ({ default: m.EmployeeProfileModal })));

const ViewLoader = () => (
  <div className="flex-1 flex items-center justify-center bg-[#080c14]">
    <div className="w-8 h-8 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
  </div>
);

export function App() {
  const { isAuthenticated, currentUser, users } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [currentTab, setCurrentTab] = useState('deals');
  const [currentWorkspace, setCurrentWorkspace] = useState<any>('candidates');
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [activePipelineId, setActivePipelineId] = useState<string>('');
  const [selectedDealId, setSelectedDealId] = useState<string | null>(null);
  
  // Mobile responsive sidebar state
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  // Modals state
  const [isCreateDealOpen, setIsCreateDealOpen] = useState(false);
  const [createDealStageId, setCreateDealStageId] = useState<string | undefined>(undefined);

  const handleOpenCreateDeal = (stageId?: string) => {
    setCreateDealStageId(stageId);
    setIsCreateDealOpen(true);
  };

  const [isQROpen, setIsQROpen] = useState(false);
  const [qrChannel, setQrChannel] = useState<'whatsapp' | 'telegram'>('whatsapp');
  const [isAdminPanelOpen, setIsAdminPanelOpen] = useState(false);
  const [isUserSwitcherOpen, setIsUserSwitcherOpen] = useState(false);
  const [isCalcOpen, setIsCalcOpen] = useState(false);
  const [isObjectionsOpen, setIsObjectionsOpen] = useState(false);
  const [selectedColleague, setSelectedColleague] = useState<any | null>(null);

  // Active Call Session State (Direct dialing & logging)
  const [activeCallSession, setActiveCallSession] = useState<{
    name: string;
    phone: string;
    type: 'whatsapp' | 'telegram' | 'gsm';
    dealId?: string;
  } | null>(null);

  // Search query
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  // Automatically dismiss floating modal overlays on page navigation
  useEffect(() => {
    setIsAdminPanelOpen(false);
    setIsUserSwitcherOpen(false);
    setIsCalcOpen(false);
    setIsObjectionsOpen(false);
    setIsQROpen(false);
    setIsMobileSidebarOpen(false);
  }, [location.pathname]);

  // Deep linking: URL match for /deals/:dealId
  const dealMatch = useMatch('/deals/:dealId');
  const activeDealId = dealMatch?.params.dealId || selectedDealId;

  const handleOpenDeal = (id: string) => {
    setSelectedDealId(id);
    navigate(`/deals/${id}`);
  };

  const handleCloseDeal = () => {
    setSelectedDealId(null);
    if (dealMatch) {
      if (window.history.length > 2 && (window.history.state?.idx ?? 0) > 0) {
        navigate(-1);
      } else {
        navigate('/deals');
      }
    }
  };

  // Fetch Pipelines
  const fetchPipelines = async () => {
    try {
      const res = await api.get('/pipelines');
      if (res.data && res.data.length > 0) {
        setPipelines(res.data);
        if (!activePipelineId) {
          const defaultPipe = res.data.find((p: Pipeline) => p.isDefault) || res.data[0];
          setActivePipelineId(defaultPipe.id);
        }
      }
    } catch (e) {
      console.warn('Pipelines sync:', e);
    }
  };

  useEffect(() => {
    if (isAuthenticated) {
      fetchPipelines();
    }
  }, [isAuthenticated]);

  // Real-time Push & Socket listeners
  useEffect(() => {
    if (!isAuthenticated) return;

    const handleNewMessage = (msg: any) => {
      if (document.hidden) {
        triggerNativePush(`💬 Повідомлення від ${msg.senderName || 'Клієнта'}`, {
          body: msg.text || 'Отримано медіафайл або документ'
        });
      }
    };

    const handleTaskCreated = (task: any) => {
      if (document.hidden && task?.text) {
        triggerNativePush('📋 Нове завдання в CRM', {
          body: task.text
        });
      }
    };

    socket.on('new_message', handleNewMessage);
    socket.on('task_created', handleTaskCreated);

    return () => {
      socket.off('new_message', handleNewMessage);
      socket.off('task_created', handleTaskCreated);
    };
  }, [isAuthenticated]);

  const [isMobileChatActive, setIsMobileChatActive] = useState(false);

  useEffect(() => {
    const handler = (e: any) => {
      setIsMobileChatActive(Boolean(e.detail?.active));
    };
    window.addEventListener('crm:mobile-chat-toggle', handler);
    return () => window.removeEventListener('crm:mobile-chat-toggle', handler);
  }, []);

  useEffect(() => {
    if (!location.pathname.startsWith('/inbox')) {
      setIsMobileChatActive(false);
    }
  }, [location.pathname]);

  if (!isAuthenticated) {
    return <LoginPage />;
  }

  const activePipeline = pipelines.find(p => p.id === activePipelineId) || pipelines[0] || {
    id: 'default',
    name: 'Воронка роботодавців',
    isDefault: true,
    sortOrder: 0,
    stages: []
  };

  const handleOpenQRModal = (channel?: 'whatsapp' | 'telegram') => {
    setQrChannel(channel || 'whatsapp');
    setIsQROpen(true);
  };

  // Secure Auth Guard: Gate entire CRM behind modern enterprise Login Screen
  if (!isAuthenticated) {
    return <LoginPage />;
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bitrix-wallpaper bg-[#070a12] text-slate-100 font-['Inter',sans-serif]">
      {/* Sidebar Navigation */}
      <Sidebar
        currentTab={currentTab}
        setCurrentTab={setCurrentTab}
        openQRModal={handleOpenQRModal}
        openUserSwitcher={() => setIsUserSwitcherOpen(true)}
        openCalculator={() => setIsCalcOpen(true)}
        openObjections={() => setIsObjectionsOpen(true)}
        openAdminPanel={() => setIsAdminPanelOpen(true)}
        isMobileOpen={isMobileSidebarOpen}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
      />

      {/* Main Workspace Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
        {/* Top Navbar */}
        <Navbar
          currentWorkspace={currentWorkspace}
          setCurrentWorkspace={setCurrentWorkspace}
          pipelines={pipelines}
          activePipelineId={activePipelineId}
          setActivePipelineId={setActivePipelineId}
          openCreateDeal={() => handleOpenCreateDeal()}
          openQRModal={handleOpenQRModal}
          openAdminPanel={() => setIsAdminPanelOpen(true)}
          openUserSwitcher={() => setIsUserSwitcherOpen(true)}
          openObjections={() => setIsObjectionsOpen(true)}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          onToggleMobileSidebar={() => setIsMobileSidebarOpen(prev => !prev)}
          onOpenDeal={handleOpenDeal}
        />

        {/* Dynamic Views & Bitrix24 Right Utility Widgets + Right Quick Dock */}
        <main className={`flex-1 flex overflow-hidden ${isMobileChatActive ? 'pb-0' : 'pb-[calc(4rem+env(safe-area-inset-bottom,0px))]'} md:pb-0`}>
          <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
            <Suspense fallback={<ViewLoader />}>
              <Routes>
                <Route path="/" element={<Navigate to="/deals" replace />} />
                
                <Route path="/feed" element={<LiveFeedView />} />

                <Route path="/deals" element={
                  <ErrorBoundary fallbackTitle="Помилка завантаження воронки угод">
                    <KanbanBoard
                      pipeline={activePipeline}
                      pipelines={pipelines}
                      onSelectPipeline={setActivePipelineId}
                      projectId={currentWorkspace}
                      searchQuery={searchQuery}
                      refreshTrigger={refreshTrigger}
                      onOpenDeal={handleOpenDeal}
                      openCreateDeal={handleOpenCreateDeal}
                    />
                  </ErrorBoundary>
                } />

                <Route path="/deals/:dealId" element={
                  <ErrorBoundary fallbackTitle="Помилка завантаження воронки угод">
                    <KanbanBoard
                      pipeline={activePipeline}
                      pipelines={pipelines}
                      onSelectPipeline={setActivePipelineId}
                      projectId={currentWorkspace}
                      searchQuery={searchQuery}
                      refreshTrigger={refreshTrigger}
                      onOpenDeal={handleOpenDeal}
                      openCreateDeal={handleOpenCreateDeal}
                    />
                  </ErrorBoundary>
                } />

                <Route path="/inbox" element={
                  <UnifiedInbox
                    onOpenDeal={handleOpenDeal}
                    openQRModal={handleOpenQRModal}
                  />
                } />

                <Route path="/candidates" element={<CandidatesView />} />
                <Route path="/candidates/:candidateId" element={<CandidatesView />} />
                <Route path="/integrations" element={<IntegrationsView />} />

                <Route path="/tasks" element={
                  <TasksView onOpenDeal={handleOpenDeal} />
                } />

                <Route path="/contacts" element={
                  <ContactsView onOpenDeal={handleOpenDeal} />
                } />
                <Route path="/contacts/:contactId" element={
                  <ContactsView onOpenDeal={handleOpenDeal} />
                } />

                <Route path="/analytics" element={<AnalyticsView />} />
                
                <Route path="/automation" element={
                  <AutomationView pipelines={pipelines} />
                } />

                <Route path="*" element={<Navigate to="/feed" replace />} />
              </Routes>
            </Suspense>
          </div>

          {/* Bitrix24 Right Utility Sidebar (Live Pulse, Pinned Notice, Tasks Role Breakdown, Birthdays) */}
          <aside className="hidden xl:block w-72 2xl:w-80 border-l border-white/10 bg-transparent flex-shrink-0 overflow-y-auto">
            <RightWidgetSidebar
              onOpenTasks={() => navigate('/tasks')}
              onOpenFeed={() => navigate('/feed')}
              onInviteColleagues={() => setIsAdminPanelOpen(true)}
              onOpenDeal={(dealId) => handleOpenDeal(dealId)}
              onCallUser={(name, phone) => {
                const found = (users || []).find(u => u && (u.name === name || u.phone === phone));
                if (found) {
                  setSelectedColleague(found);
                } else {
                  setSelectedColleague({ id: `colleague-${Date.now()}`, name, phone, status: 'online' });
                }
              }}
            />
          </aside>

          {/* Bitrix24 Far-Right Vertical Dock (Colleagues Online Stack & 1-Click Call Button) */}
          <div className="hidden lg:flex">
            <RightQuickDock
              onQuickCall={() => {
                setActiveCallSession({
                  name: 'Швидкий виклик',
                  phone: '+380',
                  type: 'gsm'
                });
              }}
              onOpenMessenger={() => navigate('/inbox')}
              onSelectColleague={(colleague) => {
                setSelectedColleague(colleague);
              }}
            />
          </div>
        </main>

        {/* Native Mobile Bottom Navigation Bar (Apple Frosted Glass Dock with Safe Area Insets) */}
        {!isMobileChatActive && (
          <div className="md:hidden fixed bottom-0 left-0 right-0 h-[calc(4rem+env(safe-area-inset-bottom,0px))] pb-[env(safe-area-inset-bottom,0px)] bg-slate-950/85 backdrop-blur-2xl border-t border-white/[0.12] z-40 flex items-center justify-around px-2 select-none shadow-[0_-10px_35px_rgba(0,0,0,0.6)]">
            <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/20 to-transparent pointer-events-none" />
            
            <button
              onClick={() => { setCurrentTab('deals'); navigate('/deals'); }}
              className={`flex flex-col items-center justify-center gap-1 flex-1 py-1.5 min-h-[48px] rounded-2xl transition-all duration-150 active:scale-90 ${
                location.pathname.startsWith('/deals') 
                  ? 'text-blue-400 font-bold bg-blue-500/10' 
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Kanban className="w-5 h-5 stroke-[2.2]" />
              <span className="text-[11px] font-medium tracking-tight">Воронка</span>
            </button>

            <button
              onClick={() => { setCurrentTab('inbox'); navigate('/inbox'); }}
              className={`flex flex-col items-center justify-center gap-1 flex-1 py-1.5 min-h-[48px] rounded-2xl transition-all duration-150 active:scale-90 ${
                location.pathname.startsWith('/inbox') 
                  ? 'text-emerald-400 font-bold bg-emerald-500/10' 
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <MessageSquare className="w-5 h-5 stroke-[2.2]" />
              <span className="text-[11px] font-medium tracking-tight">Чати</span>
            </button>

            <button
              onClick={() => { setCurrentTab('candidates'); navigate('/candidates'); }}
              className={`flex flex-col items-center justify-center gap-1 flex-1 py-1.5 min-h-[48px] rounded-2xl transition-all duration-150 active:scale-90 ${
                location.pathname.startsWith('/candidates') 
                  ? 'text-purple-400 font-bold bg-purple-500/10' 
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Users className="w-5 h-5 stroke-[2.2]" />
              <span className="text-[11px] font-medium tracking-tight">Кандидати</span>
            </button>

            <button
              onClick={() => { setCurrentTab('tasks'); navigate('/tasks'); }}
              className={`flex flex-col items-center justify-center gap-1 flex-1 py-1.5 min-h-[48px] rounded-2xl transition-all duration-150 active:scale-90 ${
                location.pathname.startsWith('/tasks') 
                  ? 'text-amber-400 font-bold bg-amber-500/10' 
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <CheckSquare className="w-5 h-5 stroke-[2.2]" />
              <span className="text-[11px] font-medium tracking-tight">Завдання</span>
            </button>

            <button
              onClick={() => setIsMobileSidebarOpen(true)}
              className="flex flex-col items-center justify-center gap-1 flex-1 py-1.5 min-h-[48px] rounded-2xl text-slate-400 hover:text-white transition-all duration-150 active:scale-90"
            >
              <Menu className="w-5 h-5 stroke-[2.2]" />
              <span className="text-[11px] font-medium tracking-tight">Меню</span>
            </button>
          </div>
        )}
      </div>

      {/* Deal Detail Modal — Deep Linking & Direct URL Support */}
      {activeDealId && (
        <ErrorBoundary fallbackTitle="Помилка відкриття картки клієнта" onClose={handleCloseDeal}>
          <Suspense fallback={null}>
            <DealDetailModal
              dealId={activeDealId}
              pipeline={activePipeline}
              onClose={handleCloseDeal}
              onDealUpdated={() => setRefreshTrigger(prev => prev + 1)}
              onDealDeleted={() => {
                handleCloseDeal();
                setRefreshTrigger(prev => prev + 1);
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Create Deal Modal */}
      {isCreateDealOpen && (
        <CreateDealModal
          pipelines={pipelines}
          activePipelineId={activePipelineId}
          initialStageId={createDealStageId}
          onClose={() => {
            setIsCreateDealOpen(false);
            setCreateDealStageId(undefined);
          }}
          onDealCreated={(newDeal) => {
            setIsCreateDealOpen(false);
            setCreateDealStageId(undefined);
            setRefreshTrigger(prev => prev + 1);
            if (newDeal?.id) {
              handleOpenDeal(newDeal.id);
            }
          }}
        />
      )}

      {/* WhatsApp & Telegram QR Gateway Modal */}
      {isQROpen && (
        <QRConnectModal
          initialChannel={qrChannel}
          onClose={() => setIsQROpen(false)}
        />
      )}

      {/* Admin Panel Modal */}
      {isAdminPanelOpen && (
        <Suspense fallback={null}>
          <AdminPanelModal
            onClose={() => setIsAdminPanelOpen(false)}
          />
        </Suspense>
      )}

      {/* User Switcher / RBAC Security Matrix Modal */}
      {isUserSwitcherOpen && (
        <Suspense fallback={null}>
          <UserSwitcherModal
            onClose={() => setIsUserSwitcherOpen(false)}
          />
        </Suspense>
      )}

      {/* Recruiting Commission Calculator Modal */}
      {isCalcOpen && (
        <Suspense fallback={null}>
          <RecruitingCalculatorModal
            onClose={() => setIsCalcOpen(false)}
          />
        </Suspense>
      )}

      {/* Objections & Scripting Cheat-Sheet Modal */}
      {isObjectionsOpen && (
        <Suspense fallback={null}>
          <ObjectionsCheatSheetModal
            onClose={() => setIsObjectionsOpen(false)}
          />
        </Suspense>
      )}

      {/* Employee Profile Card Modal — Info card with explicit call/chat actions */}
      {selectedColleague && (
        <Suspense fallback={null}>
          <EmployeeProfileModal
            colleague={selectedColleague}
            onClose={() => setSelectedColleague(null)}
            onCall={(name, phone) => {
              setActiveCallSession({
                name,
                phone,
                type: 'gsm'
              });
            }}
            onChat={() => {
              navigate('/inbox');
            }}
            onFilterDeals={(managerName) => {
              navigate('/deals');
              setSearchQuery(managerName);
            }}
          />
        </Suspense>
      )}

      {/* Direct Contact & Call Outcome Logger Modal */}
      {activeCallSession && (
        <CallModal
          contactName={activeCallSession.name}
          phoneNumber={activeCallSession.phone}
          channel={activeCallSession.type}
          dealId={activeCallSession.dealId}
          onClose={() => setActiveCallSession(null)}
        />
      )}
    </div>
  );
}
