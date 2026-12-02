import { useQueryClient } from '@tanstack/react-query';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useId } from 'react';
import { getGetIssueQueryKey, useVoteOnContent } from '@papermorning/api-client';
import type { Issue, FeedbackValue } from '@papermorning/api-client';

export function Feedback({
  issue,
  contentKey,
  subject,
}: {
  issue: Issue;
  contentKey: string;
  subject: string;
}) {
  const id = useId();
  const query = useQueryClient();
  const key = getGetIssueQueryKey(issue.id);
  const selected = issue.feedback[contentKey];
  const vote = useVoteOnContent({
    mutation: {
      onMutate: () => query.cancelQueries({ queryKey: key }),
      onSuccess: (result) => {
        query.setQueryData<Issue>(
          key,
          (previous) =>
            previous && {
              ...previous,
              feedback: { ...previous.feedback, [result.contentKey]: result.value },
            },
        );
      },
    },
  });
  const save = (value: FeedbackValue) => {
    if (value !== selected && !vote.isPending)
      vote.mutate({ id: issue.id, contentKey, data: { value } });
  };
  return (
    <section className="feedback-panel" aria-labelledby={id}>
      <div>
        <h2 id={id}>{subject} faydalı mıydı?</h2>
        <p
          className={vote.isError ? 'inline-error' : 'status-text'}
          role={vote.isError ? 'alert' : 'status'}
        >
          {vote.isError
            ? 'Geri bildiriminiz kaydedilemedi. Yeniden deneyin.'
            : vote.isPending
              ? 'Geri bildiriminiz kaydediliyor…'
              : selected
                ? 'Geri bildiriminiz kaydedildi.'
                : ''}
        </p>
      </div>
      <div className="feedback-buttons" role="group" aria-labelledby={id}>
        <button
          className="button secondary"
          type="button"
          disabled={vote.isPending}
          aria-pressed={selected === 1}
          onClick={() => save(1)}
        >
          <ThumbsUp aria-hidden="true" /> Faydalı
        </button>
        <button
          className="button secondary"
          type="button"
          disabled={vote.isPending}
          aria-pressed={selected === -1}
          onClick={() => save(-1)}
        >
          <ThumbsDown aria-hidden="true" /> Faydalı değil
        </button>
      </div>
    </section>
  );
}
