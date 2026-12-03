/**
 * Fabrix on your network: FBRX Server's own Fabrix page, made for phones and tablets, on a port of its own. Everyone in
 * the directory who may use Fabrix signs in with their one account; each has their own chats. What the AI may do
 * follows what the person may do in the server's console.
 */

/** The page's default port: the web's own, so a phone opens https://fabrix.lan with nothing more to type. */
export const FABRIX_WEB_DEFAULT_PORT = 443;
/** The name a gate answers to with its own address in each network (fabrix.lan). */
export const FABRIX_WEB_DEFAULT_NAME = 'fabrix';
/** How long a phone stays signed in without being used. */
export const FABRIX_WEB_SESSION_DAYS = 30;

/**
 * What the AI does for someone on the page. all: what it does in the console (the server's policy; what needs a yes
 * waits for an administrator). answers: it answers, with no tools, no memory and no help from other computers.
 */
export type FabrixWebAccess = 'all' | 'answers';

/** The person signed in to the page. */
export interface FabrixWebPerson {
  username: string;
  fullName: string;
  access: FabrixWebAccess;
  /** They answer what the AI asks before it acts (administrators of the server). */
  approves: boolean;
}

/** A phone or tablet signed in to the page, for the console. */
export interface FabrixWebSession {
  id: string;
  username: string;
  device: string;
  ip: string | null;
  createdAt: string;
  lastSeenAt: string;
}

export interface FabrixWebStatus {
  enabled: boolean;
  port: number;
  /** The name it has on this gate's networks (fabrix: fabrix.lan). */
  name: string;
  /** The page answers on its port. */
  listening: boolean;
  /** Why it does not (the port is taken, say). */
  error: string | null;
  /** Where to open it, the best first. */
  urls: string[];
  /** The first address as a QR code (a data: URL), for a phone's camera. */
  qr: string | null;
  /** The FBRX core (the ai role) answers. */
  ai: { installed: boolean; running: boolean };
  /** People in the directory who may use Fabrix and can sign in. */
  people: number;
  /**
   * On a gate: the networks whose devices cannot reach the page yet (no firewall rule in what runs), and whether the
   * gate answers to the page's name yet. Changes wait in what is being edited until they are committed.
   */
  gate: { closed: string[]; named: boolean; pending: boolean } | null;
  /** Its certificate is the server's own (phones warn once, until it is trusted on them). */
  selfSigned: boolean;
  sessions: FabrixWebSession[];
}

/** What the page shows of the server's AI before and after signing in. */
export interface FabrixWebHello {
  /** The AI's name (Fabrix unless the server's settings call it something else). */
  name: string;
  /** The server's name. */
  server: string;
  me: FabrixWebPerson | null;
  /** The AI answers (the ai role is installed and the core runs). */
  ready: boolean;
  /** Why it does not, or what it is busy getting ready. */
  note: string | null;
}

/** One of the person's chats, in the list. */
export interface FabrixWebChat {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
}

/** A message as the page shows it: what was said, the files that came with it, the steps the AI took. */
export interface FabrixWebMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  files: string[];
  steps: Array<{ name: string; status: string }>;
}

/** Something the AI wants to do that waits for a yes. */
export interface FabrixWebQuestion {
  id: string;
  title: string;
  risk: string;
  reason: string;
  /** What exactly it would do (the command it would run, say), short. */
  detail: string | null;
}

/** A chat opened on the page, with the answer being written and what waits for a yes. */
export interface FabrixWebThread {
  id: string;
  title: string;
  messages: FabrixWebMessage[];
  run: { runId: string; step: string | null; reply: string } | null;
  waiting: FabrixWebQuestion[];
}
