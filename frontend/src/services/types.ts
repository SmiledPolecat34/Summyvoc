export interface User { id: string; name: string; email: string; role: 'ADMIN' | 'USER'; mustChangePassword: boolean; preferences?: Record<string, unknown> }
export interface Quota { limits: { dailyAudioMinutes: number; dailyLlmRequests: number; storageMb: number }; used: { audioMinutes: number; llmRequests: number } }
export interface Me { user: User; quota: Quota }

export type RecStatus = 'DRAFT' | 'RECORDING' | 'UPLOADED' | 'PROCESSING' | 'QUOTA_WAIT' | 'COMPLETED' | 'FAILED';
export interface Recording {
  id: string; title: string; source: string; language: string | null; durationSec: number; status: RecStatus;
  favorite: boolean; tags: string[]; folderId: string | null; metadata: { pages?: number; origin?: string; notionUrl?: string; error?: string; needsReimport?: boolean; keptSec?: number; resumeAt?: string; quotaReason?: string; quotaModel?: string | null }; createdAt: string; updatedAt: string;
  documents?: { type: string }[]; jobs?: { progress: number; status: string; runAfter?: string }[];
}
export interface Segment { id: string; position: number; startSec: number; endSec: number; text: string; speaker: string | null }
export interface DocSummary { id: string; type: 'SUMMARY' | 'STUDY_SHEET'; kind: string; title: string; version: number; userEdited: boolean; updatedAt: string }
export interface Doc extends DocSummary { contentMd: string; recordingId: string; params: Record<string, unknown> }
export interface DocVersion { id: string; version: number; contentMd: string; source: string; note: string | null; createdAt: string }
export interface Job { id: string; type: string; updatedAt?: string; attempts?: number; maxAttempts?: number; recording?: { id: string; title: string; status: string } | null; status: 'QUEUED' | 'RUNNING' | 'WAITING_QUOTA' | 'COMPLETED' | 'FAILED' | 'CANCELED'; runAfter?: string; progress: number; error: string | null; result?: Record<string, unknown> | null; recordingId?: string | null; createdAt?: string }
export interface Folder { id: string; name: string; color: string; parentId: string | null; _count?: { recordings: number } }
export interface ExternalExport { provider: string; contentKind: string; url: string; status: string; syncedAt: string }

export interface QuizQ { id: string; type: 'mcq_single' | 'mcq_multi' | 'true_false' | 'open' | 'cloze'; question: string; options?: string[]; topic?: string }
export interface QuizResult { id: string; correct: boolean; given: unknown; expected: unknown; explanation: string; topic: string | null; sourceRef: number | null }
export interface Flashcard { id: string; recordingId: string; front: string; back: string; box: number; sourceRef: number | null; nextReviewAt: string }

export interface SnippetPart { text: string; match: boolean }
export interface SearchHit { kind: 'recording' | 'transcript' | 'summary' | 'study' | 'folder'; recordingId?: string; folderId?: string; documentId?: string; title: string; startSec?: number; isDoc?: boolean; snippet: SnippetPart[]; date: string; language?: string | null }

export interface ChatSource { ref: string; recordingId: string; title: string; startSec: number; endSec: number; text: string; isDoc?: boolean }
export interface ChatMsg { id?: string; role: 'user' | 'assistant'; content: string; sources?: ChatSource[] }

export interface QuotaWindow { key: string; label: string; limit: number; safeLimit: number; used: number; remaining: number; resetsAt: string | null; source: 'estimate' }
export interface QuotaReported { limitRequestsDay: number | null; remainingRequestsDay: number | null; limitTokensMinute: number | null; remainingTokensMinute: number | null; observedAt: string; lastLimitHit: string | null; lastError: string | null; lastLimitAt: string | null; blockedUntil: string | null }
export interface QuotaModel {
  model: string; kind: 'transcription' | 'llm'; role: 'primary' | 'fallback'; windows: QuotaWindow[];
  keyCount?: number; perKey?: { label: string; invalid: boolean; availableNow: boolean; nextAvailableAt: string | null; limiting?: string | null; windows: QuotaWindow[]; reported?: QuotaReported | null }[];
  availableNow: boolean; nextAvailableAt: string | null; limiting: string | null;
  reported: QuotaReported | null;
}
export interface QuotaOverview { keys?: { count: number; labels: string[] }; margin: number; segmentSeconds: number; models: QuotaModel[]; queue: { queued: number; running: number; waitingQuota: number; nextResumeAt: string | null } }
