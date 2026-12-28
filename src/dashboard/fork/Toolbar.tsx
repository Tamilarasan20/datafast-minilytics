import type { ComponentProps } from 'react';
import { BOTS_FILTER, BOTS_SHOWN } from '../../shared/fork/people';
import { Glyph } from '../components/Glyph';
import { Toolbar as Upstream } from '../components/Toolbar';

export * from '../components/Toolbar';

/** Upstream's toolbar plus the "Real people" switch. It's on by default and hides visits that look automated (see src/worker/fork/people.ts). */
export function Toolbar(props: ComponentProps<typeof Upstream>) {
  const { q, update, compact } = props;
  const on = q.filters[BOTS_FILTER] !== BOTS_SHOWN;
  const toggle = () => {
    const { [BOTS_FILTER]: _, ...rest } = q.filters;
    update({ filters: on ? { ...rest, [BOTS_FILTER]: BOTS_SHOWN } : rest });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="max-sm:w-full">
        <Upstream {...props} />
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={toggle}
        title="Leaves out visits with one page, 0 seconds and no clicks. These are likely bots, but a few can be real people. Nothing is deleted."
        className={`btn h-9 px-3 text-xs font-medium ${on ? 'border-emerald-500 text-zinc-900' : 'text-zinc-700'} ${compact ? 'max-sm:hidden' : ''}`}
      >
        <Glyph name={on ? 'check' : 'user'} size={14} className={on ? 'text-emerald-500' : 'text-zinc-400'} />
        Real people
      </button>
    </div>
  );
}
