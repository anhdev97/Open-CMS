'use client';

// Page actions in the editors (page-actions goal 11): everything on a builder canvas (the page editor's blocks, its
// base page frame, the block builder) is in an `editor` action scope, so `run` buttons, `b.action()` code blocks and
// Forms never run there and show "Runs <label>" with the label from the action manifest, in the admin's locale.
import { useMemo, type ReactNode } from 'react';
import { ActionScope } from '@opencloudcms/core/blocks/client';
import { getActiveLocale, t } from '../i18n';
import { actionLabels, useActionManifest } from '../lib/actions';

export function EditorActionScope({ children }: { children?: ReactNode }) {
  const state = useActionManifest();
  const locale = getActiveLocale();
  const labels = useMemo(() => (state.status === 'ok' ? actionLabels(state.manifest, locale) : undefined), [state, locale]);
  return (
    <ActionScope mode="editor" labels={labels} runsText={t('blockBuilder.action.runs')}>
      {children}
    </ActionScope>
  );
}
