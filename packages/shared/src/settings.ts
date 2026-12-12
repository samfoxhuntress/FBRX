import { z } from 'zod';
import { CLI_MODEL_RE } from './cli-agents';
import type { Tier } from './license';
import { DEFAULT_LOCAL_API_PORT, DEFAULT_RUNTIME_PORT, UPDATE_CHANNELS } from './constants';
import { ALERT_CHANNELS } from './ext';
import { PROTECTION_DEFAULT_FEED, SCAN_TIME_PATTERN } from './protection';
import { ASSIST_MODES, ASSIST_PRIORITIES, ASSIST_TOOLS } from './mesh-assist';
import { isCidr, MESH_TRAFFIC_CLASSES } from './net';
import { BROWSER_SEARCH_ENGINES } from './browser';
import { DEFAULT_OUTPUT_FOLDER, IMAGE_GENERATORS, IMAGE_SIZES, WEB_SEARCH_ENGINES } from './creations';
import { DEFAULT_SNAPSHOT_FOLDER, SNAPSHOT_AFTER } from './snapshots';

/** Built-in color themes (see the desktop theme studio). "fabrics" is the FBRX OS brand look. */
export const THEME_PRESETS = ['fabrics', 'tropical', 'neon', 'ember', 'midnight', 'graphite', 'ocean', 'forest', 'orchid', 'paper', 'contrast', 'blackhole'] as const;
export type ThemePreset = (typeof THEME_PRESETS)[number];
/** Background textures. "theme" uses each theme's own (palms for Tropical, weave for Honey, …). */
export const TEXTURES = ['theme', 'none', 'weave', 'linen', 'grain', 'grid', 'dots', 'carbon', 'waves', 'palms', 'stars'] as const;
export type Texture = (typeof TEXTURES)[number];
export const AI_RESOURCES = ['light', 'balanced', 'full'] as const;
export type AiResources = (typeof AI_RESOURCES)[number];
export const DEFAULT_MESH_PORT = 47800;

/**
 * Speech recognition models (Whisper, run on this computer). Downloaded once from Hugging Face into the data folder;
 * the .en models only understand English but are faster and more accurate at it.
 */
export const VOICE_MODELS = [
  { id: 'whisper-tiny.en', repo: 'Xenova/whisper-tiny.en', name: 'Fastest', sizeMB: 41, english: true, note: 'Quick on any computer; misses more words' },
  { id: 'whisper-base.en', repo: 'Xenova/whisper-base.en', name: 'Recommended', sizeMB: 78, english: true, note: 'A good balance of speed and accuracy' },
  { id: 'whisper-small.en', repo: 'Xenova/whisper-small.en', name: 'Most accurate', sizeMB: 249, english: true, note: 'Best results; a second or two slower' },
  { id: 'whisper-base', repo: 'Xenova/whisper-base', name: 'Many languages', sizeMB: 78, english: false, note: 'Understands about 100 languages' },
] as const;
export type VoiceModelId = (typeof VOICE_MODELS)[number]['id'];
export const VOICE_MODEL_IDS = VOICE_MODELS.map((m) => m.id) as [VoiceModelId, ...VoiceModelId[]];
/**
 * Natural voices: the Kokoro speech model (Apache-2.0) with its English voices, run on this computer and downloaded
 * once. In settings a natural voice is saved as "natural:<id>" in voice.voiceName.
 */
export const NATURAL_VOICE_PACK = {
  id: 'natural-voices',
  repo: 'onnx-community/Kokoro-82M-v1.0-ONNX',
  name: 'Natural voices',
  sizeMB: 107,
  note: 'Lifelike voices made on this computer, British and American',
} as const;
export const NATURAL_PREFIX = 'natural:';
export const NATURAL_VOICES = [
  { id: 'bm_george', name: 'George', accent: 'British', who: 'man', note: 'An older British gentleman: the butler' },
  { id: 'bm_fable', name: 'Fable', accent: 'British', who: 'man', note: 'A warm storyteller' },
  { id: 'bm_lewis', name: 'Lewis', accent: 'British', who: 'man', note: 'Deep and unhurried' },
  { id: 'bm_daniel', name: 'Daniel', accent: 'British', who: 'man', note: 'Crisp and clear' },
  { id: 'bf_emma', name: 'Emma', accent: 'British', who: 'woman', note: 'Polished and friendly' },
  { id: 'bf_isabella', name: 'Isabella', accent: 'British', who: 'woman', note: 'Bright and lively' },
  { id: 'bf_alice', name: 'Alice', accent: 'British', who: 'woman', note: 'Calm and even' },
  { id: 'bf_lily', name: 'Lily', accent: 'British', who: 'woman', note: 'Soft-spoken' },
  { id: 'af_heart', name: 'Heart', accent: 'American', who: 'woman', note: 'Warm and natural' },
  { id: 'af_bella', name: 'Bella', accent: 'American', who: 'woman', note: 'Expressive' },
  { id: 'af_nicole', name: 'Nicole', accent: 'American', who: 'woman', note: 'Hushed, close to the microphone' },
  { id: 'af_sarah', name: 'Sarah', accent: 'American', who: 'woman', note: 'Clear and steady' },
  { id: 'af_aoede', name: 'Aoede', accent: 'American', who: 'woman', note: 'Gentle' },
  { id: 'af_kore', name: 'Kore', accent: 'American', who: 'woman', note: 'Confident' },
  { id: 'af_sky', name: 'Sky', accent: 'American', who: 'woman', note: 'Light and quick' },
  { id: 'am_michael', name: 'Michael', accent: 'American', who: 'man', note: 'Friendly and relaxed' },
  { id: 'am_fenrir', name: 'Fenrir', accent: 'American', who: 'man', note: 'Deep and strong' },
  { id: 'am_puck', name: 'Puck', accent: 'American', who: 'man', note: 'Playful' },
  { id: 'am_adam', name: 'Adam', accent: 'American', who: 'man', note: 'Plain and direct' },
  { id: 'am_eric', name: 'Eric', accent: 'American', who: 'man', note: 'Businesslike' },
  { id: 'am_liam', name: 'Liam', accent: 'American', who: 'man', note: 'Young and easygoing' },
  { id: 'am_onyx', name: 'Onyx', accent: 'American', who: 'man', note: 'Low and smooth' },
] as const;
export type NaturalVoiceId = (typeof NATURAL_VOICES)[number]['id'];
export type VoiceDownloadId = VoiceModelId | typeof NATURAL_VOICE_PACK.id;
export const VOICE_DOWNLOAD_IDS = [...VOICE_MODEL_IDS, NATURAL_VOICE_PACK.id] as [VoiceDownloadId, ...VoiceDownloadId[]];

/** Speaking speed, in words per minute. 180 is an ordinary conversational pace; FBRX starts a little brisker. */
export const VOICE_WPM = { min: 120, max: 360, default: 210 } as const;

/** mesh: another FBRX computer's own AI (an FBRX Server's, say), reached over FBRX Mesh. */
export const PROVIDER_TYPES = ['local-runtime', 'ollama', 'openai-compatible', 'openai', 'anthropic', 'mesh', 'fbrx-cloud', 'fbrx-endpoint'] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

/** An agent behind the chat (Settings → Agent → Agents for the chat). */
export const AgentConnectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fbrx') }),
  z.object({
    kind: z.literal('hermes'),
    /** A Hermes profile (its default when empty). */
    profile: z.string().regex(/^[A-Za-z0-9._-]{0,64}$/, 'A profile name is letters, digits, dots, dashes and underscores').optional(),
    /** A model for Hermes to use (its own setting when empty). */
    model: z.string().max(200).optional(),
  }),
  // The command-line AI apps on this computer (2.8.0): signed in with the person's own account, their own model unless
  // set.
  z.object({ kind: z.literal('claude-code'), model: z.string().regex(CLI_MODEL_RE, 'A model name is letters, digits and . _ : / -').optional() }),
  z.object({ kind: z.literal('codex'), model: z.string().regex(CLI_MODEL_RE, 'A model name is letters, digits and . _ : / -').optional() }),
  z.object({ kind: z.literal('gemini'), model: z.string().regex(CLI_MODEL_RE, 'A model name is letters, digits and . _ : / -').optional() }),
]);
export type AgentConnection = z.infer<typeof AgentConnectionSchema>;
/** The agents behind the chat that are not FBRX's own: Hermes Agent and the command-line apps. */
export type OutsideAgent = Exclude<AgentConnection, { kind: 'fbrx' }>;
/** The agents a chat can have behind it: primary, secondary, tertiary. */
export const AGENT_SLOTS = ['Primary', 'Secondary', 'Tertiary'] as const;

export const ProviderConfigSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-_]*$/),
  type: z.enum(PROVIDER_TYPES),
  name: z.string().min(1).max(120),
  enabled: z.boolean(),
  baseUrl: z.string().url().optional(),
  /** Name of the vault secret holding the API key. Keys never live in settings. */
  apiKeySecret: z.string().optional(),
  defaultModel: z.string().optional(),
  /** True when requests leave the machine. Governed by policy.ai.allowCloudProviders. */
  cloud: z.boolean(),
  /**
   * The tools this agent is shown: "all", "focused" (the ones the chat is about, briefly described, for a small model)
   * or "auto" (by how much it holds). Any tool it may use still works either way.
   */
  tools: z.enum(['auto', 'all', 'focused']).optional(),
  /** For a mesh provider: the paired computer whose AI it is (its mesh device id). */
  peer: z.string().max(64).optional(),
});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export const SettingsSchema = z.object({
  general: z.object({
    deviceName: z.string().max(120),
    theme: z.enum(['system', 'dark', 'light']),
    launchAtLogin: z.boolean(),
    minimizeToTray: z.boolean(),
    telemetry: z.boolean(),
    /** First-run setup finished (travels with backups so a restored machine skips onboarding). */
    onboardingComplete: z.boolean(),
    /**
     * How much the menu shows: simple (the AI, Governance, help and Settings, with the plain Home) or advanced (every
     * page the edition has, in sections). Chosen on the first screen; Essentials always shows the simple menu.
     */
    mode: z.enum(['simple', 'advanced']),
  }),
  /**
   * The Lab: the Terminal (PowerShell or the shell, FBRX/1, and from Pro the code lab and device consoles), the virtual
   * lab and FBRX Server. It stays in FBRX OS in every edition, so the troubleshooting tools are there when another app
   * or the license is not.
   */
  lab: z.object({
    /**
     * In the menu: `auto` shows it in the advanced menu and hides it in the simple one (Essentials always has that).
     */
    show: z.enum(['auto', 'on', 'off']),
    /** The Terminal for the person at the computer. An organization turns it off (and locks it) from FBRX Command. */
    terminal: z.boolean(),
  }),
  ai: z.object({
    defaultProvider: z.string(),
    defaultModel: z.string(),
    /**
     * When the model fails, the second and third choices carry on with the same conversation, in order (an empty
     * model is the provider's own).
     */
    fallbacks: z.array(z.object({ providerId: z.string().min(1), model: z.string() })).max(3),
    /**
     * The agents behind the chat, primary first: the first answers, and when it cannot (not there, or it fails), the
     * next carries on with the same message. fbrx: FBRX's own agent, with the models above. hermes: Hermes Agent on
     * this computer, through its command line (Ultra and up; its profile, and its model when not its own default).
     */
    agents: z.array(AgentConnectionSchema).min(1).max(3),
    /**
     * Where new chats run: an FBRX Server paired over FBRX Mesh (its Mesh id), with its agent, tools and memory, or
     * null for this computer. Each chat can be set where it starts.
     */
    server: z.string().max(64).nullable(),
    systemPrompt: z.string().max(20000),
    temperature: z.number().min(0).max(2),
    providers: z.array(ProviderConfigSchema),
    /** The agent's display name throughout the app. */
    agentName: z.string().min(1).max(40),
    /** New chats start offline: the first internet tool asks permission to go online. */
    newChatsOffline: z.boolean(),
    /**
     * How much of the computer a local model may use: light (a quarter of the processor, lowest priority), balanced
     * (half, below-normal priority) or full (all but one core). Applies to the built-in runtime and to Ollama.
     */
    resources: z.enum(AI_RESOURCES),
    /** Longest answer the model may write in one go, in tokens (0 = the provider's own limit). */
    maxOutputTokens: z.number().int().min(0).max(128000),
    /**
     * The most cloud AI may read and write on this computer in a month, in tokens (0 = no limit). Past three quarters
     * the agent works sparingly and says so; at the limit it stops cleanly and new chats with cloud models wait.
     */
    monthlyBudgetTokens: z.number().int().min(0).max(1_000_000_000),
    /** Context window for Ollama models, in tokens (0 = Ollama's own setting). The built-in runtime uses runtime.contextSize. */
    ollamaContext: z.number().int().min(0).max(262144),
    /**
     * Let a model on this computer that can think before answering (Qwen3 and the like) do so. Off, it answers
     * straight away: on a processor, its thinking can take minutes before the first word.
     */
    localThinking: z.boolean(),
    /** Show what the agent is thinking and doing while it works. */
    showThinking: z.boolean(),
    /** Where the documents and pictures the agent makes are saved (${DOCUMENTS}, ${DESKTOP} and ${HOME} work). */
    outputFolder: z.string().min(1).max(500),
    /**
     * How the agent makes pictures from a description (creations.ts): which generator, the AI provider whose images
     * endpoint it uses (images-api), the image server's address (txt2img), the model, and the size.
     */
    images: z.object({
      generator: z.enum(IMAGE_GENERATORS),
      providerId: z.string().max(64),
      url: z.string().max(500),
      model: z.string().max(200),
      size: z.enum(IMAGE_SIZES),
    }),
    /** Where the agent searches the web (and the SearXNG server's address). */
    webSearch: z.object({ engine: z.enum(WEB_SEARCH_ENGINES), url: z.string().max(500) }),
  }),
  voice: z.object({
    /** Speech recognition model (see VOICE_MODELS). */
    sttModel: z.enum(VOICE_MODEL_IDS),
    /** Microphone device id; empty = the system default. */
    micId: z.string().max(300),
    /** Voice used to read replies aloud: a system voice's name, "natural:<id>" for a natural voice, or empty for the system default. */
    voiceName: z.string().max(300),
    /** Speaking speed in words per minute. */
    wpm: z.number().int().min(VOICE_WPM.min).max(VOICE_WPM.max),
    pitch: z.number().min(0.5).max(1.5),
    /** Read the agent's replies aloud. */
    readReplies: z.boolean(),
    /** Send what you said as soon as it is written down (otherwise it waits in the box for you to check). */
    autoSend: z.boolean(),
    /** Hands-free: listen again after each spoken reply, until you stop. */
    handsFree: z.boolean(),
    /** Say a short "I heard you, looking into it" after a spoken message. */
    acknowledge: z.boolean(),
    /** A soft sound while the agent works on a spoken message. */
    thinkingSound: z.boolean(),
  }),
  appearance: z.object({
    preset: z.enum(THEME_PRESETS),
    /** Custom accent color (#rrggbb), or empty to use the preset's. */
    accent: z.string().regex(/^(#[0-9a-fA-F]{6})?$/),
    density: z.enum(['compact', 'comfortable', 'spacious']),
    fontScale: z.number().min(0.85).max(1.3),
    texture: z.enum(TEXTURES),
    /** How strong the texture is, 0–100 %. Older versions saved subtle / medium / bold. */
    textureStrength: z.preprocess((v) => (typeof v === 'string' ? (({ subtle: 35, medium: 50, bold: 100 }) as Record<string, number>)[v] ?? v : v), z.number().min(0).max(100)),
    radius: z.enum(['sharp', 'rounded', 'soft']),
    /**
     * The sidebar's icons: all in the theme's accent (one color, the default), each section in its own color, all in
     * one color you pick (navIconColor), or plain.
     */
    navIcons: z.enum(['accent', 'sections', 'custom', 'plain']),
    /** The color for navIcons "custom" (#rrggbb). */
    navIconColor: z.string().regex(/^(#[0-9a-fA-F]{6})?$/),
    /** How strong the tint behind the sidebar's icons is, 0–100 % (50: as it always was). */
    navIconStrength: z.number().min(0).max(100),
    reduceMotion: z.boolean(),
    splash: z.boolean(),
    splashSound: z.boolean(),
    /** Easter eggs, jokes and Bruce the Goose. An organization can turn them off. */
    easterEggs: z.boolean(),
    /** Bruce the Goose peeks out from behind the FBRX window's cards and buttons now and then, on his own. */
    gooseVisits: z.boolean(),
    /** What Bruce wears: dressed for the season where you are (auto), or a season you pick. */
    gooseSeason: z.enum(['auto', 'winter', 'spring', 'summer', 'fall']),
    /** Fun extras stay hidden until someone enters 418 as a license key, Ultra or not (see funEnabled). */
    funUnlocked: z.boolean(),
    /** Visual effects: full (glass, glows, animation), light (shown as "Lite": flat and quick) or auto (Lite on small PCs). */
    effects: z.enum(['auto', 'full', 'light']),
  }),
  /**
   * Quick snippets (stored as `macros` for compatibility): type /trigger in the chat, the Terminal, FBRX/1 or the
   * clipboard editor and it pastes. The text may contain {date}, {time}, {datetime}, {name}, {callme}, {host},
   * {clipboard} and {cursor}. Macros in the app's sense are keyboard shortcuts (spotlight.hotkey, clipboard.hotkey).
   */
  macros: z
    .array(
      z.object({
        id: z.string().max(40),
        trigger: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,23}$/),
        description: z.string().max(120),
        text: z.string().max(5000),
        scope: z.enum(['everywhere', 'chat', 'terminal']),
      }),
    )
    .max(200),
  /** Pages that open in a window of their own, so they sit beside FBRX (and any other app). */
  windows: z.object({
    terminal: z.boolean(),
    /** The chat with the agent. */
    agent: z.boolean(),
  }),
  /**
   * Your own macros: a keyboard shortcut that types a command or text into whatever app you are in (FBRX puts it on the
   * clipboard and pastes it; on a Mac you press ⌘V). Placeholders as in quick snippets. Added in Snippets → Macros, or
   * from a command anywhere in FBRX with "Add to macros".
   */
  keyMacros: z
    .array(
      z.object({
        id: z.string().max(40),
        name: z.string().min(1).max(80),
        /** An Electron accelerator ("Control+Alt+1"); empty while it has no shortcut yet. */
        hotkey: z.string().max(60),
        text: z.string().min(1).max(5000),
      }),
    )
    .max(50),
  clipboard: z.object({
    /** Keep a history of copied text while FBRX runs (in memory only; never written to disk). */
    history: z.boolean(),
    /** The macro (global keyboard shortcut) that opens the clipboard history anywhere; empty turns it off. */
    hotkey: z.string().max(60),
    /** Paste the copy you pick straight into the app you were in (otherwise it is only put on the clipboard). */
    autoPaste: z.boolean(),
    /** Saved transform pipelines for the clipboard processor. */
    macros: z
      .array(
        z.object({
          id: z.string().max(40),
          name: z.string().min(1).max(60),
          steps: z.array(z.object({ op: z.string().max(40), a: z.string().max(500).optional(), b: z.string().max(500).optional(), flag: z.boolean().optional() })).max(30),
        }),
      )
      .max(100),
  }),
  /**
   * What the AI remembers about the person (memory.ts), kept on this computer only: the last day of conversations
   * (short term) and lasting facts (long term). Identity and money numbers are never kept (privacy.ts).
   */
  memory: z.object({
    enabled: z.boolean(),
    /** The last 24 hours of conversations, in every new chat. */
    shortTerm: z.boolean(),
    /** Lasting facts about the person, in every chat. */
    longTerm: z.boolean(),
    /** Picks up facts from what the person says ("I live in…", "my email is…"), besides what the AI is told to remember. */
    learn: z.boolean(),
    /** Private kinds of fact the person lets it keep (they never leave this computer). */
    keep: z.object({ address: z.boolean(), location: z.boolean(), contact: z.boolean(), payment: z.boolean(), birthday: z.boolean() }),
    /** With a cloud AI: general facts go along with the messages (never private ones), or nothing does. */
    cloud: z.enum(['general', 'none']),
  }),
  /** Pop-up notifications (notifications.ts): which kinds, where they show and their sound. */
  notifications: z.object({
    enabled: z.boolean(),
    /** auto: in FBRX while it is in front, otherwise the system's notification center; app; system; both. */
    show: z.enum(['auto', 'app', 'system', 'both']),
    sound: z.enum(['fbrx', 'system', 'off']),
    volume: z.number().min(0).max(1),
    /** Kinds turned off (NOTIFICATION_KINDS ids). */
    muted: z.array(z.string().max(64)).max(64),
  }),
  /**
   * Presenter-safe mode, for when the screen is on a projector or shared in a meeting: notifications stay quiet,
   * clipboard history is masked, private lists (chats, alerts, credentials, tickets) are blurred, and Bruce stays
   * hidden.
   */
  presenter: z.object({
    /** Turned on by hand (Settings, the tray, the top bar or its shortcut). */
    enabled: z.boolean(),
    /** Turns on by itself while a second screen or projector is connected. */
    auto: z.boolean(),
    hideNotifications: z.boolean(),
    maskClipboard: z.boolean(),
    blurPrivate: z.boolean(),
    /** The macro (global keyboard shortcut) that switches it on and off; empty turns it off. */
    hotkey: z.string().max(60),
  }),
  /** FBRX Snapshot: pictures of the screen, marked up and shared (snapshots.ts). */
  snapshot: z.object({
    /** Where they are saved; ${PICTURES} and the other folder names work here. */
    folder: z.string().min(1).max(500),
    /** The shortcut that starts one (an area to drag out, or a window or screen); empty turns it off. */
    hotkey: z.string().max(60),
    /** The Print Screen key starts one too (instead of the system's own). */
    printScreen: z.boolean(),
    /** Each new snapshot goes on the clipboard, ready to paste. */
    copy: z.boolean(),
    after: z.enum(SNAPSHOT_AFTER),
  }),
  /** Who uses this computer: shown on Dash and used by the agent. */
  profile: z.object({
    name: z.string().max(60),
    /** What FBRX and the agent call you ("Sam", "Sir"); empty uses the first name. */
    callMe: z.string().max(40),
  }),
  spotlight: z.object({
    enabled: z.boolean(),
    hotkey: z.string().max(60),
    fileSearch: z.boolean(),
    webSearch: z.enum(['google', 'bing', 'duckduckgo']),
  }),
  alerts: z.object({
    rules: z.record(z.string(), z.object({ enabled: z.boolean(), threshold: z.number().nullable() })),
    channels: z.object({
      desktop: z.boolean(),
      mobile: z.boolean(),
      organisation: z.boolean(),
      /** fbrx: FBRX Alert v1 JSON, signed with the vault secret named in secretName (its all-clears too). */
      webhook: z.object({ enabled: z.boolean(), url: z.string(), format: z.enum(['slack', 'teams', 'discord', 'ntfy', 'json', 'fbrx']), secretName: z.string() }),
      /** RFC 5424 syslog to a SIEM or log server: udp or tcp on 514, tls on 6514. */
      syslog: z.object({ enabled: z.boolean(), host: z.string(), port: z.number().int().min(1).max(65535), protocol: z.enum(['udp', 'tcp', 'tls']) }),
      email: z.object({
        enabled: z.boolean(),
        host: z.string(),
        port: z.number().int().min(1).max(65535),
        secure: z.boolean(),
        user: z.string(),
        from: z.string(),
        to: z.string(),
        /** Vault secret holding the SMTP password. */
        passwordSecret: z.string(),
      }),
    }),
    routing: z.object({ info: z.array(z.enum(ALERT_CHANNELS)), warning: z.array(z.enum(ALERT_CHANNELS)), critical: z.array(z.enum(ALERT_CHANNELS)) }),
    quietHours: z.object({ enabled: z.boolean(), start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/) }),
    cooldownMinutes: z.number().int().min(1).max(1440),
  }),
  /** The help desk working on this computer from a ticket it sent. */
  helpdesk: z.object({
    /** ask: the person lets them in once per ticket; allow: no question; off: never. Commands follow the policy. */
    assist: z.enum(['ask', 'allow', 'off']),
  }),
  /** Messages: chat with your other devices (Mesh) and the computers in your organization. */
  messages: z.object({
    /** The Messages page, and messages reaching this computer at all. */
    enabled: z.boolean(),
    /** Talk with the other computers in the organization (FBRX Command passes the messages on). */
    organization: z.boolean(),
    /** A notification when a message arrives (not for the conversation open on screen). */
    notify: z.boolean(),
  }),
  mesh: z.object({
    enabled: z.boolean(),
    port: z.number().int().min(1024).max(65535),
    /** What happens when another device asks this computer's agent to do something. */
    incoming: z.enum(['ask', 'allow', 'deny']),
    /** Mesh Assist: computers on the mesh lending each other their AI. */
    assist: z.object({
      /** Bring another computer's AI in: off, ask the person here first, or on its own. */
      request: z.enum(ASSIST_MODES),
      /** Hand the task over when the agent runs out of steps. */
      onStepLimit: z.boolean(),
      /** Hand the task over when the AI provider fails (credits, quota, rate limit, outage). */
      onProviderError: z.boolean(),
      /** The agent may consult other computers' agents itself, mid-task (tools mesh.helpers, mesh.consult). */
      agentMayConsult: z.boolean(),
      /** Lend this computer's AI to others: off, ask the person here first, or on its own. */
      offer: z.enum(ASSIST_MODES),
      /** What this computer's agent may do while helping another. */
      tools: z.enum(ASSIST_TOOLS),
      /** Help given at the same time. */
      maxConcurrent: z.number().int().min(1).max(8),
      /** Steps one piece of help may take here. */
      maxSteps: z.number().int().min(1).max(100),
      /** How urgent this computer's own requests are. */
      priority: z.enum(ASSIST_PRIORITIES),
      /** An urgent request from a controller may stop lower-priority help running here. */
      allowPreempt: z.boolean(),
      /**
       * This computer's own requests go to its AI model before work done for other computers (Mesh Assist, a lent
       * model): an FBRX Server's people never wait behind the mesh.
       */
      hostFirst: z.boolean(),
      /** Roles this computer announces (servers: ai, virtual, command, …). */
      roles: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)).max(16),
      /**
       * FBRX Server only: this server sends work as an administrator would (a controller), where its console's
       * administrators turn that on. Desktops ignore it: there, running FBRX as administrator is what counts. Either
       * way a controller is obeyed only by computers that gave it the Controller permission.
       */
      controller: z.boolean(),
    }),
    /**
     * Prefer Mesh: how mesh traffic (Mesh Assist included) travels. With it on, computers reach each other through
     * the preferred mesh networks first (an AI or server VLAN, for example), keep their connections open, and mark
     * the traffic with a priority class that switches and FBRX Gate honor.
     */
    network: z.object({
      preferMesh: z.boolean(),
      /** The mesh networks, in order of preference (CIDR, e.g. 10.20.0.0/24). */
      subnets: z.array(z.string().refine(isCidr, 'Enter a network like 10.20.0.0/24')).max(8),
      /** DSCP class mesh traffic is marked with. */
      trafficClass: z.enum(MESH_TRAFFIC_CLASSES),
      /** The mesh networks are set up for jumbo frames (MTU 9000): check that they really are. */
      jumbo: z.boolean(),
    }),
  }),
  runtime: z.object({
    enabled: z.boolean(),
    autoStart: z.boolean(),
    binaryPath: z.string(),
    modelId: z.string(),
    port: z.number().int().min(1024).max(65535),
    /** The built-in model's context window in tokens; 0 is Auto (as much as this computer's memory holds, up to 64k). */
    contextSize: z.number().int().refine((n) => n === 0 || (n >= 512 && n <= 262144), 'Auto (0), or 512 to 262,144 tokens'),
    /** Keep the context's memory in 8 bits with flash attention: about twice the context in the same memory. */
    compactContext: z.boolean(),
    gpuLayers: z.number().int().min(-1).max(999),
    threads: z.number().int().min(0).max(256),
    /** Stop the runtime after this many idle minutes to give the memory back (0 = keep it loaded); it starts again when needed. */
    idleStopMinutes: z.number().int().min(0).max(1440),
  }),
  localApi: z.object({
    enabled: z.boolean(),
    port: z.number().int().min(1024).max(65535),
    /** Listen on all interfaces (for FBRX peers on the LAN). Tokens are still required. */
    allowRemote: z.boolean(),
  }),
  backup: z.object({
    scheduleEnabled: z.boolean(),
    intervalHours: z.number().int().min(1).max(24 * 30),
    retention: z.number().int().min(1).max(365),
    directory: z.string(),
    includeModels: z.boolean(),
    /** Vault secret that holds the passphrase used for scheduled (unattended) snapshots. */
    passphraseSecret: z.string(),
  }),
  fleet: z.object({
    heartbeatSeconds: z.number().int().min(10).max(3600),
  }),
  /**
   * Support mode on a computer that belongs to an organization: off unless the organization turns it on (a managed
   * setting from FBRX Command). A computer on its own may always use a support pass.
   */
  support: z.object({
    allowOnManaged: z.boolean(),
  }),
  /** FBRX Browser (the web browser inside FBRX OS). The allow/block lists are usually set by an organization. */
  browser: z.object({
    homepage: z.string().max(2000),
    searchEngine: z.enum(Object.keys(BROWSER_SEARCH_ENGINES) as [keyof typeof BROWSER_SEARCH_ENGINES]),
    /** Ask sites not to track you (sends the Do Not Track / Global Privacy Control signals). */
    doNotTrack: z.boolean(),
    /** Open new tabs in a private view by default (nothing kept once the tab closes). */
    privateByDefault: z.boolean(),
    /** Fabrix reads the page to answer questions about it (off keeps page text on the computer, unread). */
    aiAssist: z.boolean(),
    /** Addresses only an organization may change (managed). The person adds their own blocks too. */
    blocked: z.array(z.string().max(300)).max(500),
    allowed: z.array(z.string().max(300)).max(500),
    /** Safe browsing on a student's or child's computer (set by the organization). */
    safeBrowsing: z.boolean(),
  }),
  /** The Vault's password keeper. */
  passwords: z.object({
    /** FBRX Browser offers to save a sign-in after you sign in to a site. */
    offerToSave: z.boolean(),
    /** Sites FBRX Browser never offers to save a sign-in for (what siteOf gives). */
    neverSave: z.array(z.string().max(253)).max(500),
    /** A copied password or 2-step code leaves the clipboard after this many seconds (0 = it stays). */
    clearClipboardSeconds: z.number().int().min(0).max(600),
  }),
  /**
   * FBRX View: what a remote session shares with this computer. FBRX Command can turn either off (and lock it), for
   * computers where nothing may come or go that way.
   */
  view: z.object({
    /** The clipboard, both ways: text (and pictures, on remote desktop). */
    clipboard: z.boolean(),
    /** Files: sent to the other computer and saved here from it (remote desktop, and SSH's Files). */
    files: z.boolean(),
  }),
  updates: z.object({
    channel: z.enum(UPDATE_CHANNELS),
    autoDownload: z.boolean(),
    autoInstall: z.boolean(),
    /** Look for new versions in the FBRX repository and offer them. */
    checkRepo: z.boolean(),
    /** A version the person chose to skip (no more reminders for it). */
    skipVersion: z.string().max(40),
  }),
  /** Calendars (Outlook / Microsoft 365 accounts and calendar links) shown in Calendar, on Dash and to the agent. */
  calendar: z.object({
    /** Remind this many minutes before a meeting starts (0 = no reminders). */
    remindMinutes: z.number().int().min(0).max(120),
    /** How often to fetch the calendars, in minutes. */
    syncMinutes: z.number().int().min(5).max(240),
    microsoft: z.object({
      /**
       * Application (client) ID of a Microsoft Entra app registration for "Mobile and desktop applications" with the
       * redirect URI http://localhost. Empty uses the one built into this copy of FBRX, if it has one. Organizations
       * set it for every computer from FBRX Command (Configuration → profile settings).
       */
      clientId: z.string().max(80),
      /** "common" (work, school and personal accounts), "organizations", "consumers", or a tenant ID or domain. */
      tenant: z.string().max(120),
      /** Only read calendars: FBRX asks for read access and cannot add events. */
      readOnly: z.boolean(),
    }),
  }),
  /** Antivirus: what protects this computer, and FBRX Shield's own settings. */
  protection: z.object({
    /** "auto", "shield" (FBRX Shield), "defender" (Microsoft Defender) or "product:<id>" (an antivirus found here). */
    provider: z.string().max(80),
    shield: z.object({
      /** Check new files in Downloads and on the desktop as soon as they arrive. */
      watchDownloads: z.boolean(),
      /** Move malware into quarantine straight away (suspicious files are only reported). */
      autoQuarantine: z.boolean(),
      /** Report suspicious files (disguised programs, scripts that download and run code, macros from the internet…). */
      heuristics: z.boolean(),
      /** Keep the threat database (known-malware fingerprints) up to date. */
      updateSignatures: z.boolean(),
      /** Where the threat database comes from: a list of SHA-256 fingerprints, one per line. */
      feedUrl: z.string().max(500),
      /** A quick scan every day or week (a computer that was off at the time scans when it is next on). */
      schedule: z.enum(['off', 'daily', 'weekly']),
      /** When it runs, 24-hour local time ("21:30"). Endpoint Ultra chooses it; other editions run at the default. */
      scheduleTime: z.string().regex(SCAN_TIME_PATTERN),
      /** The day a weekly scan runs: 0 = Sunday … 6 = Saturday (Endpoint Ultra chooses it). */
      scheduleDay: z.number().int().min(0).max(6),
      /** Endpoint Ultra: also scan with ClamAV when it is installed. */
      useClamAV: z.boolean(),
      /** Endpoint Ultra: ask VirusTotal about suspicious files (needs a VIRUSTOTAL_API_KEY in Credentials). */
      useVirusTotal: z.boolean(),
      /** Folders and files FBRX Shield skips. */
      exclusions: z.array(z.string().max(1000)).max(200),
    }),
  }),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SYSTEM_PROMPT = `You are the built-in operations agent of FBRX OS running on the user's workstation.
You are precise, security-conscious and efficient. Use the tools available to you to inspect and act on the
system when it helps answer the request. Prefer read-only tools before tools that change state. Explain what
you did and why in a short summary. Never reveal secrets, credentials or API keys, even if a tool returns them.`;

export const DEFAULT_PROVIDERS: ProviderConfig[] = [
  { id: 'local', type: 'local-runtime', name: 'FBRX Local Runtime', enabled: true, cloud: false },
  { id: 'ollama', type: 'ollama', name: 'Ollama', enabled: true, baseUrl: 'http://127.0.0.1:11434', cloud: false },
  {
    id: 'anthropic',
    type: 'anthropic',
    name: 'Anthropic Claude',
    enabled: false,
    baseUrl: 'https://api.anthropic.com',
    apiKeySecret: 'ANTHROPIC_API_KEY',
    defaultModel: 'claude-opus-5-5',
    cloud: true,
  },
  {
    id: 'openai',
    type: 'openai',
    name: 'OpenAI',
    enabled: false,
    baseUrl: 'https://api.openai.com/v1',
    apiKeySecret: 'OPENAI_API_KEY',
    cloud: true,
  },
];

export const DEFAULT_SETTINGS: Settings = {
  general: {
    deviceName: '',
    theme: 'dark',
    launchAtLogin: false,
    minimizeToTray: true,
    telemetry: true,
    onboardingComplete: false,
    mode: 'advanced',
  },
  lab: { show: 'auto', terminal: true },
  ai: {
    defaultProvider: 'local',
    defaultModel: '',
    fallbacks: [],
    agents: [{ kind: 'fbrx' }],
    server: null,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    temperature: 0.2,
    providers: DEFAULT_PROVIDERS,
    agentName: 'Fabrix',
    newChatsOffline: true,
    resources: 'balanced',
    maxOutputTokens: 0,
    monthlyBudgetTokens: 0,
    localThinking: false,
    ollamaContext: 0,
    showThinking: true,
    outputFolder: DEFAULT_OUTPUT_FOLDER,
    images: { generator: 'draw', providerId: '', url: '', model: '', size: '1024x1024' },
    webSearch: { engine: 'public', url: '' },
  },
  voice: {
    sttModel: 'whisper-base.en',
    micId: '',
    voiceName: '',
    wpm: VOICE_WPM.default,
    pitch: 1,
    readReplies: false,
    autoSend: true,
    handsFree: false,
    acknowledge: true,
    thinkingSound: true,
  },
  appearance: {
    preset: 'tropical',
    accent: '',
    density: 'comfortable',
    fontScale: 1,
    texture: 'none',
    textureStrength: 50,
    radius: 'rounded',
    navIcons: 'accent',
    navIconColor: '',
    navIconStrength: 50,
    reduceMotion: false,
    splash: true,
    splashSound: true,
    easterEggs: true,
    gooseVisits: true,
    gooseSeason: 'auto',
    funUnlocked: false,
    effects: 'auto',
  },
  macros: [
    { id: 'm-sig', trigger: 'sig', description: 'Sign off with your name', text: 'Thanks,\n{name}', scope: 'everywhere' },
    { id: 'm-ts', trigger: 'stamp', description: 'Date and time stamp', text: '[{datetime}]', scope: 'everywhere' },
    { id: 'm-flush', trigger: 'flushdns', description: 'Flush DNS and renew the address', text: 'ipconfig /flushdns; ipconfig /release; ipconfig /renew', scope: 'terminal' },
  ],
  keyMacros: [],
  windows: { terminal: false, agent: false },
  clipboard: {
    history: false,
    hotkey: 'Control+Alt+Z',
    autoPaste: true,
    macros: [
      { id: 'c-clean', name: 'Clean up pasted text', steps: [{ op: 'straightQuotes' }, { op: 'collapseSpaces' }, { op: 'trimLines' }, { op: 'removeBlank' }] },
      { id: 'c-ps', name: 'Lines → PowerShell array', steps: [{ op: 'trimLines' }, { op: 'removeBlank' }, { op: 'dedupe' }, { op: 'wrapLines', a: "'", b: "'" }, { op: 'join', a: ', ' }, { op: 'wrap', a: '@(', b: ')' }] },
    ],
  },
  memory: { enabled: true, shortTerm: true, longTerm: true, learn: true, keep: { address: true, location: true, contact: true, payment: false, birthday: true }, cloud: 'general' },
  notifications: { enabled: true, show: 'auto', sound: 'fbrx', volume: 0.7, muted: [] },
  presenter: {
    enabled: false,
    auto: false,
    hideNotifications: true,
    maskClipboard: true,
    blurPrivate: true,
    hotkey: 'Control+Alt+P',
  },
  snapshot: {
    folder: DEFAULT_SNAPSHOT_FOLDER,
    hotkey: 'Control+Alt+S',
    printScreen: false,
    copy: true,
    after: 'editor',
  },
  profile: {
    name: '',
    callMe: '',
  },
  spotlight: {
    enabled: true,
    hotkey: 'Alt+Space',
    fileSearch: true,
    webSearch: 'google',
  },
  alerts: {
    rules: {},
    channels: {
      desktop: true,
      mobile: true,
      organisation: true,
      webhook: { enabled: false, url: '', format: 'slack', secretName: 'FBRX_ALERTS_WEBHOOK_SECRET' },
      syslog: { enabled: false, host: '', port: 514, protocol: 'udp' },
      email: { enabled: false, host: '', port: 587, secure: false, user: '', from: '', to: '', passwordSecret: 'FBRX_SMTP_PASSWORD' },
    },
    routing: { info: ['inbox', 'syslog'], warning: ['inbox', 'desktop', 'mobile', 'syslog'], critical: ['inbox', 'desktop', 'mobile', 'organisation', 'webhook', 'email', 'syslog'] },
    quietHours: { enabled: false, start: '22:00', end: '07:00' },
    cooldownMinutes: 30,
  },
  helpdesk: { assist: 'ask' },
  messages: { enabled: true, organization: true, notify: true },
  mesh: {
    enabled: false,
    port: DEFAULT_MESH_PORT,
    incoming: 'ask',
    assist: {
      request: 'ask',
      onStepLimit: true,
      onProviderError: true,
      agentMayConsult: true,
      offer: 'ask',
      tools: 'read',
      maxConcurrent: 1,
      maxSteps: 12,
      priority: 'normal',
      allowPreempt: true,
      hostFirst: true,
      roles: [],
      controller: false,
    },
    network: {
      preferMesh: false,
      subnets: [],
      trafficClass: 'af41',
      jumbo: false,
    },
  },
  runtime: {
    enabled: true,
    autoStart: true,
    binaryPath: '',
    modelId: '',
    port: DEFAULT_RUNTIME_PORT,
    contextSize: 0,
    compactContext: true,
    gpuLayers: -1,
    threads: 0,
    idleStopMinutes: 20,
  },
  localApi: {
    enabled: true,
    port: DEFAULT_LOCAL_API_PORT,
    allowRemote: false,
  },
  backup: {
    scheduleEnabled: false,
    intervalHours: 24,
    retention: 7,
    directory: '',
    includeModels: false,
    passphraseSecret: 'FBRX_BACKUP_PASSPHRASE',
  },
  fleet: {
    heartbeatSeconds: 30,
  },
  support: {
    allowOnManaged: false,
  },
  browser: {
    homepage: '',
    searchEngine: 'duckduckgo',
    doNotTrack: true,
    privateByDefault: false,
    aiAssist: true,
    blocked: [],
    allowed: [],
    safeBrowsing: false,
  },
  passwords: {
    offerToSave: true,
    neverSave: [],
    clearClipboardSeconds: 30,
  },
  view: {
    clipboard: true,
    files: true,
  },
  updates: {
    channel: 'stable',
    autoDownload: true,
    autoInstall: false,
    checkRepo: true,
    skipVersion: '',
  },
  calendar: {
    remindMinutes: 10,
    syncMinutes: 15,
    microsoft: { clientId: '', tenant: 'common', readOnly: false },
  },
  protection: {
    provider: 'auto',
    shield: {
      watchDownloads: true,
      autoQuarantine: true,
      heuristics: true,
      updateSignatures: true,
      feedUrl: PROTECTION_DEFAULT_FEED,
      schedule: 'off',
      scheduleTime: '12:00',
      scheduleDay: 1,
      useClamAV: true,
      useVirusTotal: false,
      exclusions: [],
    },
  },
};

/** Settings paths that can never be changed remotely or by the renderer (identity-bearing). */
export const PROTECTED_SETTING_PATHS: readonly string[] = [];

/**
 * Fun extras come with every edition (Essentials, Pro and Ultra), stay hidden until someone enters 418 as a
 * license key (Settings → License; student computers have no License page), and can be switched off again (an
 * organization can lock them off). `tier` is undefined while the license loads.
 */
export function funEnabled(s: Pick<Settings, 'appearance'> | null | undefined, tier: Tier | null | undefined): boolean {
  return !!s && !!tier && s.appearance.funUnlocked && s.appearance.easterEggs;
}

/** What to call the user: their chosen form of address, else their first name, else null. */
export function addressAs(s: Pick<Settings, 'profile'> | null | undefined): string | null {
  const p = s?.profile;
  if (!p) return null;
  const call = p.callMe.trim();
  if (call) return call;
  const first = p.name.trim().split(/\s+/)[0];
  return first || null;
}

/** Whether the Lab (with the Terminal) is in the menu: the person's choice, else the advanced menu has it. */
export function labShown(s: Pick<Settings, 'lab'>, simpleMenu: boolean): boolean {
  if (!s.lab.terminal) return false;
  return s.lab.show === 'on' || (s.lab.show === 'auto' && !simpleMenu);
}
