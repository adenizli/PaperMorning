import { zodResolver } from '@hookform/resolvers/zod';
import { Check, Save } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import { useBeforeUnload, useBlocker, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { useDocumentTitle } from '../../app/route-effects';
import { Notice, Retry, SectionTitle, TextLink } from '../../components/editorial';
import {
  getGetPreferencesQueryKey,
  useGetPreferences,
  useReplacePreferences,
  useGetTopicCatalog,
} from '@papermorning/api-client';
import { apiStatus } from '../../lib/api';
import type { Preferences, UpdatePreferencesRequest, TopicCatalog } from '@papermorning/api-client';

const priorities = { LOW: 'Düşük', MEDIUM: 'Orta', HIGH: 'Yüksek' } as const;
const knowledge = { BEGINNER: 'Başlangıç', INTERMEDIATE: 'Orta', ADVANCED: 'İleri' } as const;
const languageLabel: Record<string, string> = { tr: 'Türkçe' };

function validTimezone(value: string) {
  if (!value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('tr', { timeZone: value });
    return value.includes('/') || value === 'UTC';
  } catch {
    return false;
  }
}

function toInput(preferences: Preferences): UpdatePreferencesRequest {
  const { language, timezone, dailyEmailEnabled } = preferences.reader;
  const topics = preferences.topics.map(({ topicKey, priority, knowledgeLevel }) => ({
    topicKey,
    priority,
    knowledgeLevel,
  }));
  return {
    language,
    timezone,
    dailyEmailEnabled,
    articleLimit: preferences.reader.articleLimit ?? null,
    topics,
  };
}

function UnsavedDialog({ blocker }: { blocker: ReturnType<typeof useBlocker> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const blocked = blocker.state === 'blocked';
  useEffect(() => {
    const element = dialog.current;
    if (blocked && element && !element.open) element.showModal();
    if (!blocked && element?.open) element.close();
  }, [blocked]);

  return (
    <dialog
      ref={dialog}
      className="unsaved-dialog"
      aria-labelledby="unsaved-heading"
      onCancel={(event) => {
        event.preventDefault();
        blocker.reset?.();
      }}
    >
      <h2 id="unsaved-heading">Kaydedilmemiş değişiklikler var</h2>
      <p>Bu sayfadan ayrılırsanız son değişiklikleriniz kaybolacak.</p>
      <div>
        <button
          type="button"
          className="button secondary"
          onClick={() => blocker.reset?.()}
          autoFocus
        >
          Düzenlemeye dön
        </button>
        <button type="button" className="button" onClick={() => blocker.proceed?.()}>
          Ayrıl
        </button>
      </div>
    </dialog>
  );
}

function PreferencesForm({
  preferences,
  catalog,
}: {
  preferences: Preferences;
  catalog: TopicCatalog;
}) {
  const cache = useQueryClient();
  const mutation = useReplacePreferences();
  const { topics, languages, articleLimits } = catalog;
  const selectableLimits = Array.from(
    { length: articleLimits.max - articleLimits.min + 1 },
    (_, index) => articleLimits.min + index,
  );
  const supported = new Set<string>(topics.map(({ key }) => key));
  const schema = z.object({
    language: z.custom<UpdatePreferencesRequest['language']>(
      (value) => languages.some((entry) => entry === value),
      'Desteklenen bir dil seçin.',
    ),
    timezone: z
      .string()
      .trim()
      .refine(validTimezone, 'Geçerli bir saat dilimi girin (ör. Europe/Istanbul veya UTC).'),
    dailyEmailEnabled: z.boolean(),
    articleLimit: z
      .number()
      .int()
      .min(articleLimits.min)
      .max(articleLimits.max)
      .nullable()
      .optional(),
    topics: z
      .array(
        z.object({
          topicKey: z.custom<UpdatePreferencesRequest['topics'][number]['topicKey']>(
            (value) => typeof value === 'string' && supported.has(value),
            'Desteklenen bir konu seçin.',
          ),
          priority: z.enum(['LOW', 'MEDIUM', 'HIGH']),
          knowledgeLevel: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED']),
        }),
      )
      .max(topics.length, 'En fazla katalogdaki konu sayısı kadar seçim yapabilirsiniz.'),
  });
  const {
    control,
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<UpdatePreferencesRequest>({
    defaultValues: toInput(preferences),
    resolver: zodResolver(schema),
  });
  const topicFields = useFieldArray({ control, name: 'topics' });
  const blocker = useBlocker(isDirty && !isSubmitting);

  useBeforeUnload((event) => {
    if (isDirty && !isSubmitting) event.preventDefault();
  });

  const submit = handleSubmit(async (data) => {
    try {
      await cache.cancelQueries({ queryKey: getGetPreferencesQueryKey() });
      const saved = await mutation.mutateAsync({
        data,
        params: { preserveEmail: true },
      });
      cache.setQueryData<Preferences>(getGetPreferencesQueryKey(), saved);
      reset(toInput(saved));
    } catch (error) {
      setError('root', {
        message:
          apiStatus(error) === 400
            ? 'Tercihlerinizi kontrol edin. Saat dilimi ve konu seçimleri geçerli olmalıdır.'
            : 'Tercihler kaydedilemedi. Bağlantınızı kontrol edip yeniden deneyin.',
      });
    }
  });

  const timezones = [
    'UTC',
    ...new Set(['Europe/Istanbul', ...(Intl.supportedValuesOf?.('timeZone') ?? [])]),
  ];
  return (
    <>
      <form className="preferences-form" onSubmit={submit} noValidate>
        <section aria-labelledby="topics-title">
          <SectionTitle id="topics-title">Araştırma konuları</SectionTitle>
          <p className="preferences-help" id="topic-explanation">
            <strong>Öncelik</strong>, konunun sayıda ne kadar yer alacağını belirler.{' '}
            <strong>Bilgi düzeyi</strong>, yazının hangi ayrıntı düzeyinde anlatılacağını belirler.
          </p>
          <div className="topic-grid">
            {topics.map((topic) => {
              const index = topicFields.fields.findIndex(({ topicKey }) => topicKey === topic.key);
              const selected = index >= 0;
              return (
                <fieldset className="topic-option" key={topic.key} disabled={isSubmitting}>
                  <legend className="accessible-label">{topic.labelTr}</legend>
                  <label className="topic-toggle">
                    <input
                      type="checkbox"
                      checked={selected}
                      onChange={() => {
                        if (selected) topicFields.remove(index);
                        else
                          topicFields.append({
                            topicKey: topic.key,
                            priority: 'MEDIUM',
                            knowledgeLevel: 'INTERMEDIATE',
                          });
                      }}
                    />
                    <span>{topic.labelTr}</span>
                  </label>
                  {selected && (
                    <div className="topic-ratings">
                      <label className="field">
                        <span>Öncelik</span>
                        <select
                          {...register(`topics.${index}.priority`)}
                          aria-label={`${topic.labelTr} önceliği`}
                        >
                          {Object.entries(priorities).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        <span>Bilgi düzeyi</span>
                        <select
                          {...register(`topics.${index}.knowledgeLevel`)}
                          aria-label={`${topic.labelTr} bilgi düzeyi`}
                        >
                          {Object.entries(knowledge).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  )}
                </fieldset>
              );
            })}
          </div>
          {errors.topics && (
            <p className="inline-error" role="alert">
              Konu seçimlerini kontrol edin.
            </p>
          )}
        </section>
        <section aria-labelledby="edition-size-title">
          <SectionTitle id="edition-size-title">Sayı boyutu</SectionTitle>
          <div className="locale-grid">
            <div className="field">
              <label htmlFor="article-limit">Sayı başına en fazla yazı</label>
              <Controller
                control={control}
                name="articleLimit"
                render={({ field }) => (
                  <select
                    {...field}
                    id="article-limit"
                    value={field.value ?? ''}
                    disabled={isSubmitting}
                    aria-describedby="article-limit-help"
                    aria-invalid={Boolean(errors.articleLimit)}
                    onChange={(event) =>
                      field.onChange(event.target.value === '' ? null : Number(event.target.value))
                    }
                  >
                    <option value="">Varsayılan ({articleLimits.default} yazı)</option>
                    {selectableLimits.map((limit) => (
                      <option value={limit} key={limit}>
                        {limit} yazı
                      </option>
                    ))}
                  </select>
                )}
              />
              {errors.articleLimit && (
                <p className="inline-error" role="alert">
                  Geçerli bir yazı sınırı seçin.
                </p>
              )}
              <p className="metadata" id="article-limit-help">
                Bu kurulum en fazla {articleLimits.serverMax} yazı hazırlayabilir. Uygun araştırma
                sayısı ve yayın bütçesi daha kısa bir sayıyla sonuçlanabilir.
              </p>
            </div>
          </div>
        </section>
        <section aria-labelledby="language-title">
          <SectionTitle id="language-title">Dil ve saat dilimi</SectionTitle>
          <div className="locale-grid">
            <label className="field">
              <span>Yayın dili</span>
              <select
                {...register('language')}
                disabled={isSubmitting}
                aria-invalid={Boolean(errors.language)}
              >
                {languages.map((language) => (
                  <option value={language} key={language}>
                    {languageLabel[language] ?? language}
                  </option>
                ))}
              </select>
              {errors.language && <span className="inline-error">{errors.language.message}</span>}
            </label>
            <div className="field">
              <label htmlFor="timezone">Saat dilimi</label>
              <input
                {...register('timezone')}
                id="timezone"
                list="timezones"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="Europe/Istanbul"
                disabled={isSubmitting}
                aria-invalid={Boolean(errors.timezone)}
                aria-describedby="timezone-hint"
              />
              <span className={errors.timezone ? 'inline-error' : 'metadata'} id="timezone-hint">
                {errors.timezone?.message ?? 'Örneğin Europe/Istanbul.'}
              </span>
              <datalist id="timezones">
                {timezones.map((timezone) => (
                  <option key={timezone} value={timezone} />
                ))}
              </datalist>
            </div>
          </div>
        </section>
        <div className="preferences-save">
          <div>
            {errors.root?.message && (
              <p className="inline-error" role="alert">
                {errors.root.message}
              </p>
            )}
            <p className="status-text" role="status">
              {isDirty ? (
                'Kaydedilmemiş değişiklikler var.'
              ) : mutation.isSuccess ? (
                <>
                  <Check aria-hidden="true" /> Tercihler kaydedildi.
                </>
              ) : (
                ''
              )}
            </p>
          </div>
          <button className="button" type="submit" disabled={!isDirty || isSubmitting}>
            <Save aria-hidden="true" />
            {isSubmitting ? 'Kaydediliyor…' : 'Tercihleri kaydet'}
          </button>
        </div>
      </form>
      <UnsavedDialog blocker={blocker} />
    </>
  );
}

export function PreferencesPage() {
  const preferences = useGetPreferences();
  const topics = useGetTopicCatalog();
  const { state } = useLocation();
  useDocumentTitle('Tercihler');
  return (
    <>
      <header className="page-heading">
        <h1>{state?.onboarding ? 'Okuma tercihlerinizi belirleyin' : 'Okuma tercihleri'}</h1>
        <p>
          PaperMorning sayılarının ilgi alanlarınıza ve bilgi düzeyinize göre hazırlanması için
          seçimlerinizi yapın.
        </p>
      </header>
      {preferences.isPending || topics.isPending ? (
        <Notice title="Tercihler yükleniyor" pending />
      ) : !preferences.data || !topics.data ? (
        <Notice
          title="Tercihler yüklenemedi"
          error
          action={
            <Retry
              onClick={() => {
                if (!preferences.data) void preferences.refetch();
                if (!topics.data) void topics.refetch();
              }}
            />
          }
        >
          Bağlantınızı kontrol edip yeniden deneyin.
        </Notice>
      ) : (
        <PreferencesForm preferences={preferences.data} catalog={topics.data} />
      )}
      {state?.onboarding && <TextLink to="/">Son sayı sayfasına git</TextLink>}
    </>
  );
}
