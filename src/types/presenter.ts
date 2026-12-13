export interface AudioDspConfig {
  lowShelfWarmthHz: number;
  warmthDb: number;
  clarityPeakingHz: number;
  clarityQ: number;
  clarityGainDb: number;
  highShelfAirHz: number;
  airDb: number;
  speed?: number;
}

export interface SttConfig {
  presetId: string;
  model: 'gemini-3.5-flash-lite' | 'gemini-3.8-flash';
  temperature: number;
  asrInstruction: string;
  contextHints: string;
  autoStopEnabled: boolean;
  silenceMs: number;
  vadThreshold: number;
}

export interface CharacterConfig {
  characterName: string;
  displayNameFa: string;
  subtitle: string;
  presetId: string;
  ttsEngine: string;
  voiceName: string;
  speakingRate: number;
  voiceDirectorPrompt: string;
  audioDsp: AudioDspConfig;
  stt?: SttConfig;
  greeting: string;
  headTouchLines?: string[];
  fallbackReply: string;
  noKnowledgeReply: string;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
}

export interface ShowcaseItem {
  id: string;
  badge: string;
  title: string;
  summary: string;
  highlights: string[];
  accentColor: string;
  cameraYaw: number;
  autoPrompt: string;
  imageUrl?: string;
  actionLabel?: string;
  actionUrl?: string;
}

export interface KnowledgeChunk {
  id: string;
  source: string;
  sourceType: 'pdf' | 'docx' | 'md' | 'txt' | 'url';
  title: string;
  text: string;
  tokens: string[];
}

export interface KnowledgeIndex {
  generatedAt: string;
  totalDocuments: number;
  totalChunks: number;
  chunks: KnowledgeChunk[];
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequestBody {
  message: string;
  history?: ChatTurn[];
  activeItemId?: string;
  activeItemTitle?: string;
}

export interface ChatAudioDsp {
  speed?: number;
  warmthDb?: number;
  clarityDb?: number;
  airDb?: number;
}

export interface ChatResponseBody {
  reply: string;
  audioBase64?: string;
  audioDsp?: ChatAudioDsp;
  suggestions: string[];
  sources: string[];
  provider?: string;
  knowledgeSource?: 'github-live' | 'bundled';
  error?: string;
}

export interface LipSyncFrame {
  isPlaying: boolean;
  jaw: number;
  funnel: number;
  wide: number;
  aa: number;
  oh: number;
  ou: number;
  ee: number;
  ih: number;
  closure: number;
  energy: number;
  bands: [number, number, number, number, number];
}

export type AvatarAction =
  | 'walk'
  | 'dance'
  | 'wave'
  | 'spin'
  | 'bow'
  | 'jump'
  | 'catpose'
  | 'stretch';

export interface AgentLiveStatus {
  mode: string;
  activeAction: AvatarAction | null;
  labelFa: string;
  isAutonomousDecision: boolean;
}

export type CameraMode = 'portrait' | 'upper-body';

export type PresenterStatus = 'ready' | 'thinking' | 'speaking';

export type AvatarLoadStatus = 'probing' | 'loading' | 'ready' | 'missing';
