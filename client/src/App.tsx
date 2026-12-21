import React, { useCallback, useEffect, useState } from 'react';
import { HomePage } from './pages/HomePage';
import { SetupPage } from './pages/SetupPage';
import { ChatroomPage } from './pages/ChatroomPage';

interface ToastItem {
  id: number;
  message: string;
  isError?: boolean;
}

export const App: React.FC = () => {
  const [pathname, setPathname] = useState<string>(() => window.location.pathname || '/');
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    document.documentElement.classList.add('dark');
    const onPop = () => setPathname(window.location.pathname || '/');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    if (nextPath !== window.location.pathname) {
      window.history.pushState({}, '', nextPath);
    }
    setPathname(nextPath);
    window.scrollTo({ top: 0 });
  }, []);

  const pushToast = useCallback((message: string, isError = false) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, message, isError }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  // Route matching: /, /create, /room/:code/setup, /room/:code
  const setupMatch = pathname.match(/^\/room\/([^/]+)\/setup\/?$/i);
  const roomMatch = pathname.match(/^\/room\/([^/]+)\/?$/i);

  let content: React.ReactNode;
  if (pathname === '/create' || pathname === '/create/') {
    content = <SetupPage mode="create" onNavigate={navigate} onToast={pushToast} />;
  } else if (setupMatch) {
    content = (
      <SetupPage
        mode="setup"
        roomCode={decodeURIComponent(setupMatch[1]).toUpperCase()}
        onNavigate={navigate}
        onToast={pushToast}
      />
    );
  } else if (roomMatch) {
    content = (
      <ChatroomPage
        roomCode={decodeURIComponent(roomMatch[1]).toUpperCase()}
        onNavigate={navigate}
        onToast={pushToast}
      />
    );
  } else {
    content = <HomePage onNavigate={navigate} onToast={pushToast} />;
  }

  return (
    <>
      {content}
      <div className="pointer-events-none fixed right-4 top-[68px] z-[60] flex flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="animate-fade-in pointer-events-none max-w-sm rounded-xl px-3.5 py-2.5 text-xs font-medium shadow-sm"
            style={
              t.isError
                ? {
                    backgroundColor: 'var(--crimson-solid)',
                    color: '#ffffff',
                  }
                : {
                    backgroundColor: 'var(--accent-solid)',
                    color: 'var(--accent-solid-fg)',
                  }
            }
          >
            {t.message}
          </div>
        ))}
      </div>
    </>
  );
};

export default App;
