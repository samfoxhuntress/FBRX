import { useEffect, useState } from 'react';
import type { ConsoleSession, RemoteEntry, RemoteListing } from '@fbrx/shared';
import { Button, Callout, Empty, Icons, Input, formatBytes, timeAgo, useConfirm, useToast } from '@fbrx/ui';
import { bridge, call, onEvent } from '../client';

/**
 * FBRX View's Files for an SSH console (2.7.1): the other computer's folders over SFTP, on the console's own connection.
 * Open a folder, save a file here (Downloads → FBRX View), send one there, make a folder, remove a file or an empty
 * folder. Beside the console, so you see both.
 */
export function FilesPanel({ session, onClose }: { session: ConsoleSession; onClose: () => void }) {
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [listing, setListing] = useState<RemoteListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ name: string; done: number; total: number } | null>(null);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const id = session.id;

  const open = async (path?: string) => {
    setError(null);
    try {
      setListing(await call('console.files.list', { id, ...(path ? { path } : {}) }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => onEvent('console.files.progress', (p) => p.id === id && setProgress(p.done >= p.total ? null : p)), [id]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn();
      return true;
    } catch (e) {
      toast.error(`${label} did not work`, (e as Error).message);
      return false;
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };
  const here = listing?.path ?? '';
  const join = (name: string) => `${here === '/' ? '' : here}/${name}`;

  const save = (f: RemoteEntry) =>
    run(`Saving ${f.name}`, async () => {
      const r = await call('console.files.download', { id, path: join(f.name) });
      toast.success(`Saved ${f.name}`, 'In Downloads → FBRX View.', { label: 'Show', onClick: () => void bridge.reveal?.(r.saved) });
    });
  const send = async () => {
    const localPath = await bridge.dialog?.({ kind: 'file', title: `Send a file to ${session.host}` });
    if (!localPath) return;
    if (await run('Sending', () => call('console.files.upload', { id, localPath, dir: here }))) {
      toast.success('Sent', `Into ${here} on ${session.host}.`);
      void open(here);
    }
  };
  const make = async () => {
    const name = newFolder?.trim();
    if (!name) return;
    if (/[/\\]/.test(name)) return toast.warning('Just a name', 'A folder name has no slashes: it is made in the folder open here.');
    if (await run('Making the folder', () => call('console.files.mkdir', { id, path: join(name) }))) {
      setNewFolder(null);
      void open(here);
    }
  };
  const remove = async (f: RemoteEntry) => {
    const folder = f.kind === 'folder';
    const ok = await confirm({
      title: `Remove ${f.name}?`,
      body: folder ? 'Only an empty folder is removed here.' : `It is deleted on ${session.host}: there is no undo.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok && (await run(`Removing ${f.name}`, () => call('console.files.remove', { id, path: join(f.name) })))) void open(here);
  };

  return (
    <aside className="view-files" aria-label={`Files on ${session.host}`}>
      {dialog}
      <div className="view-files-head">
        <b>Files</b>
        <span className="fx-spacer" />
        <Button size="sm" variant="ghost" icon="refresh" aria-label="Look again" title="Look again" onClick={() => void open(here || undefined)} />
        <Button size="sm" variant="ghost" icon="x" aria-label="Close Files" title="Close" onClick={onClose} />
      </div>
      <div className="view-files-path">
        <Button size="sm" variant="ghost" icon="chevronLeft" disabled={!listing?.parent} onClick={() => listing?.parent && void open(listing.parent)} title="The folder above">
          Up
        </Button>
        <span className="mono" title={here}>
          {/* Right to left keeps the end of a long path in sight; the marks keep its slashes where they belong. */}
          {here ? `\u200e${here}\u200e` : '…'}
        </span>
      </div>
      <div className="view-files-actions">
        <Button size="sm" icon="upload" disabled={!listing || !!busy} onClick={() => void send()}>
          Send a file…
        </Button>
        <Button size="sm" variant="ghost" icon="plus" disabled={!listing || !!busy} onClick={() => setNewFolder('')}>
          New folder
        </Button>
      </div>
      {newFolder !== null && (
        <form
          className="view-files-new"
          onSubmit={(e) => {
            e.preventDefault();
            void make();
          }}
        >
          <Input value={newFolder} onChange={(e) => setNewFolder(e.target.value)} placeholder="Folder name" autoFocus />
          <Button size="sm" type="submit" variant="primary" disabled={!newFolder.trim()}>
            Make
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setNewFolder(null)}>
            Cancel
          </Button>
        </form>
      )}
      {busy && (
        <div className="view-files-busy">
          {busy}
          {progress ? ` · ${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%` : '…'}
        </div>
      )}
      {error ? (
        <Callout tone="critical" title="Could not open it">
          {error}
        </Callout>
      ) : !listing ? (
        <Empty title="Opening…" />
      ) : !listing.entries.length ? (
        <Empty title="This folder is empty" />
      ) : (
        <ul className="view-files-list">
          {listing.entries.map((f) => (
            <li key={f.name}>
              {f.kind === 'folder' ? (
                <button type="button" className="view-files-name" onClick={() => void open(join(f.name))} title={`Open ${f.name}`}>
                  <Icons.folder size={15} />
                  <span>{f.name}</span>
                </button>
              ) : (
                <span className="view-files-name">
                  <Icons.file size={15} />
                  <span title={f.name}>{f.name}</span>
                </span>
              )}
              <span className="fx-muted view-files-meta">{f.kind === 'file' ? formatBytes(f.size) : f.kind === 'link' ? 'link' : ''}</span>
              <span className="fx-muted view-files-meta">{f.modified ? timeAgo(f.modified) : ''}</span>
              <span className="view-files-row-actions">
                {f.kind === 'file' && <Button size="sm" variant="ghost" icon="download" aria-label={`Save ${f.name} here`} title="Save here (Downloads → FBRX View)" disabled={!!busy} onClick={() => void save(f)} />}
                {(f.kind === 'file' || f.kind === 'folder' || f.kind === 'link') && <Button size="sm" variant="ghost" icon="trash" aria-label={`Remove ${f.name}`} title="Remove" disabled={!!busy} onClick={() => void remove(f)} />}
              </span>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
