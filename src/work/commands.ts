import type { ToolAction } from '../tools/catalog.js';
import { UserError } from '../common/errors.js';
import { workSourceSchema, type WorkRequest } from './types.js';

export function workRequest(
  text: string,
  action?: ToolAction,
): WorkRequest | null {
  const command =
    /^\/(work|briefing|connections)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(
      text.trim(),
    );
  if (command) {
    const parsed = workSourceSchema.safeParse(
      command[2]?.trim().toLowerCase() || 'all',
    );
    if (!parsed.success)
      throw new UserError(
        'INVALID_WORK_SOURCE',
        'Use all, local, github, odoo, gmail, or calendar.',
      );
    return {
      mode:
        command[1]!.toLowerCase() === 'work'
          ? 'overview'
          : command[1]!.toLowerCase() === 'briefing'
            ? 'briefing'
            : 'connections',
      source: parsed.data,
    };
  }
  if (action?.name === 'connectionStatus')
    return { mode: 'connections', source: 'all' };
  if (action?.name === 'getWorkOverview' || action?.name === 'getWorkBriefing')
    return {
      mode: action.name === 'getWorkOverview' ? 'overview' : 'briefing',
      source: action.args.source,
    };
  return null;
}
