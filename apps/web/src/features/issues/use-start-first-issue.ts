import { getGetFirstIssueStatusQueryKey, useStartFirstIssue } from '@papermorning/api-client';
import { useQueryClient } from '@tanstack/react-query';

export function useBeginFirstIssue() {
  const cache = useQueryClient();
  const queryKey = getGetFirstIssueStatusQueryKey();
  return useStartFirstIssue({
    mutation: {
      onMutate: () => cache.cancelQueries({ queryKey }),
      onSuccess: (status) => cache.setQueryData(queryKey, status),
    },
  });
}
