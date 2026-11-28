import { useCallback, useState } from 'react';
import { ApiError } from '../services/api';
import type { Job } from '../services/types';
import { errMsg, useJob, useToast } from './core';

/** Starts a server job (HTTP 202) and follows it until it ends. */
export function useRunJob(onSuccess?: (job: Job) => void) {
  const toast = useToast();
  const [jobId, setJobId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const job = useJob(jobId, (j) => {
    if (j.status === 'COMPLETED') onSuccess?.(j);
    else toast(j.error ?? 'Le traitement a échoué', 'error');
    setJobId(null);
  });

  const start = useCallback(async (request: () => Promise<{ job: Job }>) => {
    setStarting(true);
    try {
      const r = await request();
      setJobId(r.job.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'EDITED') throw e; // caller asks for confirmation
      toast(errMsg(e), 'error');
    } finally {
      setStarting(false);
    }
  }, [toast]);

  const paused = job?.status === 'WAITING_QUOTA';
  return { start, running: starting || Boolean(jobId), progress: job?.progress ?? 0, paused, resumeAt: paused ? job?.runAfter : undefined };
}
