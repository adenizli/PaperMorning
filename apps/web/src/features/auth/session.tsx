import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Notice, Retry, Wordmark } from '../../components/editorial';
import { getGetMeQueryKey, useGetMe, useLogin, useLogout } from '@papermorning/api-client';
import { apiStatus } from '../../lib/api';
import type { LoginRequest, User } from '@papermorning/api-client';

type Session = {
  user: User | null;
  pending: boolean;
  unavailable: boolean;
  expired: boolean;
  logoutPending: boolean;
  restore: () => void;
  login: (input: LoginRequest) => Promise<void>;
  logout: () => Promise<void>;
  expire: () => void;
};

const SessionContext = createContext<Session | null>(null);
type SessionEvent = 'signed-in' | 'signed-out';

function retryRequest(count: number, error: unknown) {
  const status = apiStatus(error);
  return count < 1 && (status === undefined || status >= 500);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const cache = useQueryClient();
  const query = useGetMe({
    query: {
      retry: retryRequest,
      staleTime: 0,
      refetchOnWindowFocus: 'always',
      refetchInterval: (current) => (current.state.data ? 60_000 : false),
    },
  });
  const loginMutation = useLogin({ mutation: { gcTime: 0 } });
  const logoutMutation = useLogout({ mutation: { gcTime: 0 } });
  const [deadline, setDeadline] = useState<number | null>(null);
  const [expired, setExpired] = useState(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const refetch = query.refetch;

  const clearSession = useCallback(() => {
    void cache.cancelQueries({ queryKey: getGetMeQueryKey() });
    cache.setQueryData<User | null>(getGetMeQueryKey(), null);
    setDeadline(null);
  }, [cache]);

  const expire = useCallback(() => {
    clearSession();
    setExpired(true);
  }, [clearSession]);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const next = new BroadcastChannel('papermorning.session');
    channel.current = next;
    next.onmessage = ({ data }: MessageEvent<SessionEvent>) => {
      if (data !== 'signed-in' && data !== 'signed-out') return;
      clearSession();
      setExpired(false);
      if (data === 'signed-in') void cache.resetQueries({ queryKey: getGetMeQueryKey() });
    };
    return () => {
      channel.current = null;
      next.close();
    };
  }, [cache, clearSession]);

  const unauthorized = apiStatus(query.error) === 401;
  useEffect(() => {
    if (unauthorized && query.data) expire();
  }, [unauthorized, query.data, expire]);

  useEffect(() => {
    if (deadline === null || !Number.isFinite(deadline)) return;
    const timer = window.setTimeout(expire, Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [deadline, expire]);

  async function login(input: LoginRequest) {
    try {
      const result = await loginMutation.mutateAsync({ data: input });
      clearSession();
      cache.setQueryData<User>(getGetMeQueryKey(), result.user);
      setDeadline(Date.parse(result.expiresAt));
      setExpired(false);
      channel.current?.postMessage('signed-in' satisfies SessionEvent);
    } finally {
      loginMutation.reset();
    }
  }

  async function logout() {
    try {
      await logoutMutation.mutateAsync();
      clearSession();
      setExpired(false);
      channel.current?.postMessage('signed-out' satisfies SessionEvent);
    } finally {
      logoutMutation.reset();
    }
  }

  return (
    <SessionContext.Provider
      value={{
        user: unauthorized ? null : (query.data ?? null),
        pending: query.isPending,
        unavailable: query.isError && !unauthorized && !query.data,
        expired: expired || (unauthorized && Boolean(query.data)),
        logoutPending: logoutMutation.isPending,
        restore: () => {
          void refetch();
        },
        login,
        logout,
        expire,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error('Oturum sağlayıcısı bulunamadı.');
  return value;
}

export function SessionGate() {
  const { pending, unavailable, restore } = useSession();
  if (pending || unavailable) {
    return (
      <main className="shell session-gate" id="icerik" tabIndex={-1}>
        <Wordmark linked={false} />
        {pending ? (
          <Notice title="Oturum kontrol ediliyor" pending />
        ) : (
          <Notice title="Oturum kontrol edilemedi" error action={<Retry onClick={restore} />}>
            Bağlantınızı kontrol edip yeniden deneyin.
          </Notice>
        )}
      </main>
    );
  }
  return <Outlet />;
}

function PrivateCache({ children }: { children: ReactNode }) {
  const { expire } = useSession();
  const active = useRef(true);
  const [client] = useState(() => {
    const unauthorized = (error: unknown) => {
      if (active.current && apiStatus(error) === 401) expire();
    };
    return new QueryClient({
      queryCache: new QueryCache({ onError: unauthorized }),
      mutationCache: new MutationCache({ onError: unauthorized }),
      defaultOptions: {
        queries: { staleTime: 30_000, retry: retryRequest, networkMode: 'always' },
        mutations: { networkMode: 'always' },
      },
    });
  });
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      client.clear();
    };
  }, [client]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export function RequireSession() {
  const { user } = useSession();
  const { pathname, search, hash } = useLocation();
  if (!user) {
    return <Navigate to="/login" state={{ from: pathname + search + hash }} replace />;
  }
  return (
    <PrivateCache key={user.id}>
      <Outlet />
    </PrivateCache>
  );
}
