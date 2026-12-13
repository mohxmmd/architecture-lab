import { Check, Copy, ExternalLink, Link2, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Design } from '../../engine/types';
import { api, shareUrl, type Share } from '../../net/api';
import { normalizeDesign, saveVersion } from '../../persistence/storage';
import { getScenario } from '../../scenarios';
import { useAccount } from '../../state/accountStore';
import { useDesign } from '../../state/designStore';
import { useGame } from '../../state/gameStore';
import { Button } from '../common';
import { DesignDiagram } from '../phases/DesignDiagram';
import { Dialog } from './AccountMenu';

/** "Share design": creates an immutable snapshot on the server and shows its link. Hidden when offline. */
export function ShareButton({ design, scenarioId, title }: { design: Design; scenarioId?: string; title?: string }) {
  const server = useAccount((s) => s.server);
  const [open, setOpen] = useState(false);
  if (server !== 'online') return null;
  return (
    <>
      <Button onClick={() => setOpen(true)} title="Get a link anyone can open">
        <Link2 size={14} /> Share
      </Button>
      {open && <ShareDialog design={design} scenarioId={scenarioId} title={title} onClose={() => setOpen(false)} />}
    </>
  );
}

function ShareDialog({ design, scenarioId, title, onClose }: { design: Design; scenarioId?: string; title?: string; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    api.createShare(design, scenarioId, title).then(
      (id) => live && setUrl(shareUrl(id)),
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [design, scenarioId, title]);
  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setError('Could not copy. Select the link and copy it by hand.');
    }
  };
  return (
    <Dialog title="Share this design" onClose={onClose}>
      <p className="mb-3 text-[12.5px] leading-snug text-ink-400">Anyone with the link sees a snapshot of this design and can open a copy in their own canvas. Later changes are not included.</p>
      {error ? (
        <p role="alert" className="rounded-md bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
          {error}
        </p>
      ) : !url ? (
        <p className="flex items-center gap-2 text-[13px] text-ink-300">
          <Loader2 size={14} className="animate-spin" /> Creating the link…
        </p>
      ) : (
        <div className="flex gap-2">
          <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Share link" className="min-w-0 flex-1 rounded-md border border-ink-600 bg-ink-850 px-3 py-2 font-mono text-[12px] text-ink-100 outline-none focus:border-sky-500" />
          <Button variant="primary" onClick={copy}>
            {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      )}
    </Dialog>
  );
}

function clearShareFromUrl() {
  const u = new URL(location.href);
  u.searchParams.delete('share');
  if (u.hash.startsWith('#/share/')) u.hash = '';
  history.replaceState(null, '', u.toString());
}

/** Read-only preview of a shared design, with "Open in canvas". Opened from a share link. */
export function SharePreview({ id }: { id: string }) {
  const [share, setShare] = useState<Share | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    api.getShare(id).then(setShare, (err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [id]);
  if (closed) return null;
  const close = () => (clearShareFromUrl(), setClosed(true));
  const scenario = share?.scenarioId ? getScenario(share.scenarioId) : undefined;
  const open = () => {
    if (!share) return;
    const design = normalizeDesign(share.design);
    const g = useGame.getState();
    if (scenario) {
      g.openScenario(scenario.id);
      g.setPhase('design');
    } else g.openSandbox();
    // Keep whatever was on that canvas as a version, then load the shared copy (undo also brings it back).
    const current = useDesign.getState().design;
    if (current.nodes.length > 1) saveVersion(scenario ? scenario.id : 'sandbox', structuredClone(current));
    useDesign.getState().setDesign(design, false);
    close();
  };
  return (
    <Dialog wide title={share?.title || (scenario ? `A design for ${scenario.title}` : 'A shared design')} onClose={close}>
      {error ? (
        <p role="alert" className="rounded-md bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
          {error === 'Cannot reach the server.' ? 'This share link needs the Architecture Lab server, which is not reachable right now.' : error}
        </p>
      ) : !share ? (
        <p className="flex items-center gap-2 text-[13px] text-ink-300">
          <Loader2 size={14} className="animate-spin" /> Loading the shared design…
        </p>
      ) : (
        <>
          <p className="mb-3 text-[12.5px] text-ink-400">
            {share.author ? `Shared by ${share.author}` : 'Shared anonymously'} on {new Date(share.createdAt).toLocaleDateString()}
            {scenario && <> · scenario: {scenario.title}</>}. {share.design.nodes.length} components.
          </p>
          <div className="mb-4 rounded-lg border border-ink-700 bg-ink-950 p-1.5">
            <DesignDiagram design={normalizeDesign(share.design)} compact />
          </div>
          <div className="flex gap-2">
            <Button className="flex-1 justify-center py-2" onClick={close}>
              Close
            </Button>
            <Button variant="primary" className="flex-1 justify-center py-2" onClick={open}>
              <ExternalLink size={14} /> Open in canvas
            </Button>
          </div>
          <p className="mt-2 text-[11.5px] text-ink-500">Your current design on that canvas is saved as a version first.</p>
        </>
      )}
    </Dialog>
  );
}
