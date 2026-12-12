/// <reference types="vite/client" />
import { Badge, Button, Callout, Card, Empty, Icons, Markdown } from '@fbrx/ui';
import { atLeast, type Tier } from '@fbrx/shared';
import { HOWTOS, type Howto } from './howto-data';

/** The how-tos' screenshots (docs/howto/img), bundled with the app. */
const FILES = import.meta.glob('../../../../docs/howto/img/*', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const IMAGES: Record<string, string> = Object.fromEntries(Object.entries(FILES).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]));

/**
 * The FBRX how-tos this computer's edition has: each shows from the edition its steps need (one about running an
 * FBRX Server from Black Hole Edition, say), so nobody is walked through something their edition does not have.
 */
export function howtosFor(tier: Tier, q = ''): Howto[] {
  const s = q.trim().toLowerCase();
  return HOWTOS.filter((h) => atLeast(tier, h.edition)).filter((h) => !s || `${h.title} ${h.summary} ${h.product} ${h.blocks.map((b) => ('text' in b ? b.text : b.alt)).join(' ')}`.toLowerCase().includes(s));
}

/** The how-tos as a list to pick from, by product. */
export function HowtoList({ list, onOpen }: { list: Howto[]; onOpen: (h: Howto) => void }) {
  if (!list.length) return <Empty title="No how-to like that">Try other words.</Empty>;
  const products = [...new Set(list.map((h) => h.product))];
  return (
    <>
      {products.map((p) => (
        <div key={p} className="lab-section">
          <h3>{p}</h3>
          <div className="lib-grid">
            {list
              .filter((h) => h.product === p)
              .map((h) => (
                <button key={h.id} className="choice" onClick={() => onOpen(h)}>
                  <span style={{ fontWeight: 600 }}>{h.title}</span>
                  <span className="fx-muted" style={{ fontSize: 12.5 }}>
                    {h.summary}
                  </span>
                  {h.audience === 'administrators' && (
                    <span className="howto-tag">
                      <Badge>For administrators</Badge>
                    </span>
                  )}
                </button>
              ))}
          </div>
        </div>
      ))}
    </>
  );
}

/** One how-to, step by step, with its screenshots. */
export function HowtoView({ h, onBack, onAsk }: { h: Howto; onBack: () => void; onAsk: () => void }) {
  return (
    <Card
      title={
        <span>
          <Icons.book size={15} /> {h.title}
        </span>
      }
      subtitle={`${h.product}${h.audience === 'administrators' ? ' · for administrators' : ''} · ${h.summary}`}
      actions={
        <Button size="sm" variant="ghost" icon="x" onClick={onBack}>
          Back
        </Button>
      }
    >
      <div className="howto">
        {h.blocks.map((b, i) =>
          b.k === 'h' ? (
            <h3 key={i}>{b.text}</h3>
          ) : b.k === 'img' ? (
            IMAGES[b.src] ? <img key={i} className="howto-img" src={IMAGES[b.src]} alt={b.alt} loading="lazy" /> : null
          ) : b.k === 'note' ? (
            <Callout key={i} tone="info">
              <Markdown text={b.text} />
            </Callout>
          ) : (
            <Markdown key={i} text={b.text} />
          ),
        )}
      </div>
      <div className="fx-actions" style={{ marginTop: 12 }}>
        <Button variant="primary" icon="sparkles" onClick={onAsk}>
          Ask for help with this
        </Button>
      </div>
    </Card>
  );
}
