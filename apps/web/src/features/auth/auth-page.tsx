import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { useId, useState } from 'react';
import type { InputHTMLAttributes } from 'react';
import { useForm } from 'react-hook-form';
import { Link, Navigate, useLocation } from 'react-router-dom';
import isEmail from 'validator/lib/isEmail';
import { z } from 'zod';
import { Wordmark } from '../../components/editorial';
import { useRegisterUser } from '@papermorning/api-client';
import { apiStatus } from '../../lib/api';
import type { LoginRequest, RegisterUserRequest } from '@papermorning/api-client';
import { intendedPath } from '../../lib/routes';
import { useDocumentTitle } from '../../app/route-effects';
import { useSession } from './session';

const loginSchema = z.object({
  identifier: z
    .string()
    .min(1, 'Kullanıcı adınızı veya e-posta adresinizi girin.')
    .max(254, 'En fazla 254 karakter girin.'),
  password: z.string().min(1, 'Şifrenizi girin.').max(128, 'En fazla 128 karakter girin.'),
});
const registerSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'En az 3 karakter girin.')
    .max(32, 'En fazla 32 karakter girin.')
    .regex(/^[A-Za-z0-9_.-]+$/, 'A–Z harfleri, rakam, alt çizgi, nokta ve kısa çizgi kullanın.'),
  email: z
    .string()
    .trim()
    .max(254, 'En fazla 254 karakter girin.')
    .refine(isEmail, 'Geçerli bir e-posta adresi girin.'),
  password: z.string().min(10, 'En az 10 karakter girin.').max(128, 'En fazla 128 karakter girin.'),
});

function authError(error: unknown, register = false) {
  switch (apiStatus(error)) {
    case 400:
      return 'Girdiğiniz bilgileri kontrol edin.';
    case 401:
      return 'Kullanıcı adı, e-posta adresi veya şifre hatalı.';
    case 403:
      return register ? 'Şu anda yeni hesap açılamıyor.' : 'Bu istek kabul edilmedi.';
    case 409:
      return 'Bu kullanıcı adı veya e-posta adresi zaten kullanılıyor.';
    case 429:
      return 'Çok fazla deneme yapıldı. Biraz bekleyip yeniden deneyin.';
    default:
      return 'İşlem şu anda tamamlanamadı. Bağlantınızı kontrol edip yeniden deneyin.';
  }
}

function Field({
  label,
  error,
  hint,
  password = false,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
  hint?: string;
  password?: boolean;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className={password ? 'password-field' : undefined}>
        <input
          {...input}
          id={id}
          type={password ? (visible ? 'text' : 'password') : input.type}
          aria-invalid={Boolean(error)}
          aria-describedby={error || hint ? `${id}-detail` : undefined}
        />
        {password && (
          <button
            type="button"
            aria-label={visible ? 'Şifreyi gizle' : 'Şifreyi göster'}
            aria-controls={id}
            onClick={() => setVisible(!visible)}
            disabled={input.disabled}
          >
            {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </button>
        )}
      </div>
      {error || hint ? (
        <p id={`${id}-detail`} className={error ? 'inline-error' : 'metadata'}>
          {error ?? hint}
        </p>
      ) : null}
    </div>
  );
}

function LoginForm() {
  const session = useSession();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<LoginRequest>({
    resolver: zodResolver(loginSchema),
  });
  const submit = handleSubmit(async (data) => {
    try {
      await session.login(data);
    } catch (error) {
      setError('root', { message: authError(error) });
    }
  });
  return (
    <form className="auth-form" onSubmit={submit} noValidate>
      {session.expired && (
        <p className="auth-message" role="status">
          Oturumunuz sona erdi. Okumaya devam etmek için giriş yapın.
        </p>
      )}
      <Field
        {...register('identifier')}
        label="Kullanıcı adı veya e-posta"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.identifier?.message}
        disabled={isSubmitting}
        required
      />
      <Field
        {...register('password')}
        label="Şifre"
        password
        autoComplete="current-password"
        error={errors.password?.message}
        disabled={isSubmitting}
        required
      />
      {errors.root?.message && (
        <p className="inline-error" role="alert">
          {errors.root.message}
        </p>
      )}
      <button className="button" type="submit" disabled={isSubmitting}>
        {isSubmitting ? 'Giriş yapılıyor…' : 'Giriş yap'}
        <ArrowRight aria-hidden="true" />
      </button>
    </form>
  );
}

function RegisterForm({ onAccountCreated }: { onAccountCreated: () => void }) {
  const session = useSession();
  const mutation = useRegisterUser({ mutation: { gcTime: 0 } });
  const [accountCreated, setAccountCreated] = useState(false);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<RegisterUserRequest>({
    resolver: zodResolver(registerSchema),
  });
  const submit = handleSubmit(async (data) => {
    try {
      if (!accountCreated) {
        try {
          await mutation.mutateAsync({ data });
          setAccountCreated(true);
          onAccountCreated();
        } finally {
          mutation.reset();
        }
      }
      await session.login({ identifier: data.username, password: data.password });
    } catch (error) {
      setError('root', { message: authError(error, true) });
    }
  });
  return (
    <form className="auth-form" onSubmit={submit} noValidate>
      {accountCreated && (
        <p className="auth-message" role="status">
          Hesabınız oluşturuldu. Oturum açmayı yeniden deneyebilirsiniz.
        </p>
      )}
      <Field
        {...register('username')}
        label="Kullanıcı adı"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        readOnly={accountCreated}
        error={errors.username?.message}
        disabled={isSubmitting}
        required
      />
      <Field
        {...register('email')}
        label="E-posta adresi"
        type="email"
        autoComplete="email"
        readOnly={accountCreated}
        error={errors.email?.message}
        disabled={isSubmitting}
        required
      />
      <Field
        {...register('password')}
        label="Şifre"
        autoComplete="new-password"
        password
        hint="En az 10 karakter."
        error={errors.password?.message}
        disabled={isSubmitting}
        required
      />
      {errors.root?.message && (
        <p className="inline-error" role="alert">
          {errors.root.message}
        </p>
      )}
      <button className="button" type="submit" disabled={isSubmitting}>
        {isSubmitting ? 'İşlem sürüyor…' : accountCreated ? 'Giriş yap' : 'Hesap oluştur'}
        <ArrowRight aria-hidden="true" />
      </button>
    </form>
  );
}

export function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { user } = useSession();
  const { state } = useLocation();
  const destination = intendedPath(state?.from);
  const register = mode === 'register';
  const [createdHere, setCreatedHere] = useState(false);
  const onboarding = register && createdHere;
  useDocumentTitle(register ? 'Hesap oluştur' : 'Giriş yap');
  if (user) {
    return (
      <Navigate
        to={onboarding ? '/settings' : destination}
        state={onboarding ? { onboarding: true } : undefined}
        replace
      />
    );
  }

  return (
    <main className="auth-page" id="icerik" tabIndex={-1}>
      <section className="auth-brand" aria-labelledby="brand-statement">
        <div className="auth-brand-inner">
          <Wordmark linked={false} />
          <p className="auth-subtitle">Araştırma ve Bilim Dergisi</p>
          <div className="auth-brand-copy">
            <h1 id="brand-statement">Bilim dünyasında ne değiştiğini anlayın.</h1>
            <p>
              İlgi alanlarınıza özel araştırmalar, bilimsel analizler ve yeni araştırma fırsatları.
            </p>
          </div>
          <div className="auth-ornament" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </div>
      </section>
      <section className="auth-panel" aria-labelledby="auth-title">
        <div className="auth-panel-inner">
          <h2 id="auth-title">{register ? 'Hesap oluştur' : 'Giriş yap'}</h2>
          {register ? (
            <RegisterForm onAccountCreated={() => setCreatedHere(true)} />
          ) : (
            <LoginForm />
          )}
          <p className="auth-switch">
            {register ? 'Zaten hesabınız var mı?' : 'İlk kez mi geliyorsunuz?'}{' '}
            <Link to={register ? '/login' : '/register'} state={state}>
              {register ? 'Giriş yapın' : 'Hesap oluşturun'}
            </Link>
          </p>
        </div>
      </section>
    </main>
  );
}
