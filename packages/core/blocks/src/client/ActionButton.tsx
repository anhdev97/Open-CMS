'use client';
import { resolveActionEntry, type ButtonAction } from '@opencloudcms/schema';
import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import { closeOverlay, openOverlay, toggleOverlay } from './overlay-store';
import { inEditor, runsTitle, useActionTrigger, warnNoProvider } from './action-scope';

type ActionButtonProps = {
  action: ButtonAction;
  id?: string;
  className?: string;
  style?: CSSProperties;
  'aria-label'?: string;
  'aria-describedby'?: string;
  children?: ReactNode;
};

export function ActionButton(props: ActionButtonProps) {
  // `run` delegates to the SDK's action runner; overlay and scroll keep their own (unchanged) component.
  return props.action.type === 'run' ? <RunButton {...props} action={props.action} /> : <LocalActionButton {...props} />;
}

function LocalActionButton({
  action,
  id,
  className,
  style,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  children,
}: ActionButtonProps) {
  const run = (e: { currentTarget: HTMLElement }) => {
    if (action.type === 'run') return;
    if (action.type === 'scroll') {
      document.getElementById(action.target)?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    if (action.op === 'open') return action.target ? openOverlay(action.target) : undefined;
    if (action.op === 'toggle') return action.target ? toggleOverlay(action.target) : undefined;
    if (action.target) return closeOverlay(action.target);
    const own = e.currentTarget.closest<HTMLElement>('dialog[data-ocms-overlay]');
    closeOverlay(own?.getAttribute('data-ocms-overlay') ?? undefined);
  };
  return (
    <button type="button" id={id} className={className} style={style} aria-label={ariaLabel} aria-describedby={describedBy} onClick={run}>
      {children}
    </button>
  );
}

/**
 * A `run` trigger (page-actions goals 5, 11): `runner.run(button, { name, params, page })`. In the editor it shows
 * "Runs <label>" and does nothing; in a draft preview the runner lets only `previewSafe` actions through; without
 * `<OpenCloudCmsProvider>` it is inert (never throws).
 */
function RunButton({
  action,
  id,
  className,
  style,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  children,
}: Omit<ActionButtonProps, 'action'> & { action: Extract<ButtonAction, { type: 'run' }> }) {
  const { runner, scope } = useActionTrigger();
  const editor = scope?.mode === 'editor';
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    const el = e.currentTarget;
    if (inEditor(scope, el)) {
      e.preventDefault();
      return;
    }
    if (!runner) {
      warnNoProvider(action.name);
      return;
    }
    const params = resolveActionEntry(action, scope?.entry).params ?? {};
    void runner.run(el, { name: action.name, params, page: scope?.page, preview: scope?.mode === 'preview' });
  };
  return (
    <button
      type="button"
      id={id}
      className={className}
      style={style}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      title={editor ? runsTitle(scope, action.name) : undefined}
      data-ocms-editor={editor ? '' : undefined}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
