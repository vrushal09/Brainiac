import { App as CapApp } from '@capacitor/app';
import { onAuthStateChanged } from 'firebase/auth';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from 'react-router';
import { Toaster } from 'sonner';
import { MobileNotificationBridge } from '@/data/notification-bridge';
import { MobileWorkspaceRoute } from '@/layout/MobileWorkspaceShell';
import {
  auth,
  installAuthDeepLinkListener,
  syncUserProfileRecord,
} from '@/lib/firebase';
import { isNative } from '@/lib/native';
import { startMobileUpdateWatcher } from '@/lib/updater';
import { AccountScreen } from '@/pages/AccountScreen';
import { AutomationsScreen } from '@/pages/AutomationsScreen';
import { ChatThreadScreen } from '@/pages/ChatThreadScreen';
import { InboxScreen } from '@/pages/InboxScreen';
import { ProjectDetailScreen } from '@/pages/ProjectDetailScreen';
import { ProjectsScreen } from '@/pages/ProjectsScreen';
import { ReportReaderScreen } from '@/pages/ReportReaderScreen';
import { ReportsScreen } from '@/pages/ReportsScreen';
import { RunChatScreen } from '@/pages/RunChatScreen';
import { SignInScreen } from '@/pages/SignInScreen';
import { WorkspacesHubScreen } from '@/pages/WorkspacesHubScreen';
import { applyThemeToDom, useMobileSession } from '@/stores/session';

function AndroidBackButtonHandler() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!isNative()) return;
    const sub = CapApp.addListener('backButton', ({ canGoBack }) => {
      if (useMobileSession.getState().workspaceSheetOpen) {
        useMobileSession.getState().setWorkspaceSheetOpen(false);
        return;
      }
      if (canGoBack && window.location.pathname !== '/') {
        navigate(-1);
      } else {
        void CapApp.minimizeApp();
      }
    });
    return () => {
      void sub.then((h) => h.remove());
    };
  }, [navigate]);
  return null;
}

export function MobileApp() {
  const user = useMobileSession((s) => s.user);
  const authReady = useMobileSession((s) => s.authReady);
  const setUser = useMobileSession((s) => s.setUser);
  const theme = useMobileSession((s) => s.theme);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    installAuthDeepLinkListener(setAuthError);
    startMobileUpdateWatcher();
    return onAuthStateChanged(auth, (u) => {
      setUser(u);
      if (u) void syncUserProfileRecord(u);
    });
  }, [setUser]);

  useEffect(() => {
    if (theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = () => applyThemeToDom('system');
    mq.addEventListener('change', listener);
    return () => mq.removeEventListener('change', listener);
  }, [theme]);

  return (
    <>
      <Toaster
        position="top-center"
        toastOptions={{
          className: '!bg-elevated !text-fg !border-border !rounded-2xl !text-sm !shadow-lg',
        }}
      />
      {!authReady ? (
        <div className="flex h-dvh items-center justify-center bg-bg">
          <Loader2 size={26} className="animate-spin text-accent" />
        </div>
      ) : !user ? (
        <SignInScreen initialError={authError} />
      ) : (
        <BrowserRouter>
          <AndroidBackButtonHandler />
          <MobileNotificationBridge />
          <Routes>
            <Route path="/" element={<WorkspacesHubScreen />} />
            <Route path="/:workspaceId" element={<MobileWorkspaceRoute />}>
              <Route index element={<Navigate to="projects" replace />} />
              <Route path="projects" element={<ProjectsScreen />} />
              <Route path="projects/:teamId" element={<ProjectDetailScreen />} />
              <Route path="automations" element={<AutomationsScreen />} />
              <Route path="automations/run/:runId" element={<RunChatScreen />} />
              <Route path="inbox" element={<InboxScreen />} />
              <Route path="inbox/chat/:chatId" element={<ChatThreadScreen />} />
              <Route path="reports" element={<ReportsScreen />} />
              <Route path="reports/:docId" element={<ReportReaderScreen />} />
              <Route path="account" element={<AccountScreen />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      )}
    </>
  );
}
