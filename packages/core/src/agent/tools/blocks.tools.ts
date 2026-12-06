import { z } from 'zod';
import type { BlocksService } from '../../block-builder/blocks.service';
import type { AgentTool } from '../types';

const blockName = z.string().min(1).describe('Block name, PascalCase (e.g. "HeroBanner")');

export function blockTools(blocks: BlocksService): AgentTool<any>[] {
  const listInput = z.object({});
  const getInput = z.object({ name: blockName });
  const saveInput = z.object({
    name: blockName,
    spec: z.record(z.unknown()).describe('The full composed block spec, as get_block returns it under "spec"; spec.name must equal name'),
    confirmBreaking: z.boolean().optional().describe('true to save a breaking change to a block that pages already use'),
  });
  const deleteInput = z.object({
    name: blockName,
    force: z.boolean().optional().describe('true to remove a block that pages still use'),
  });

  const list: AgentTool<typeof listInput> = {
    name: 'list_blocks',
    description: 'Lists the page blocks (core, written in code, and composed) with their source, version, usage count and problems. It takes no input.',
    input: listInput,
    permissions: ['settings.content-types'],
    write: false,
    run: () => blocks.list(),
  };
  const get: AgentTool<typeof getInput> = {
    name: 'get_block',
    description: 'Returns the spec of one composed block, its file, usage and problems. Blocks written in code cannot be read or edited here.',
    input: getInput,
    permissions: ['settings.content-types'],
    write: false,
    run: (i) => blocks.get(i.name),
  };
  const save: AgentTool<typeof saveInput> = {
    name: 'save_block',
    description:
      'Creates or updates a composed block and writes its files. Start from get_block (or an existing spec) and send the whole spec; ' +
      'a block cannot be renamed, and a breaking change to a block in use needs confirmBreaking.',
    input: saveInput,
    permissions: ['settings.content-types'],
    requires: { schemaEditable: true },
    write: true,
    run: (i) => blocks.save(i.name, { spec: i.spec, confirmBreaking: i.confirmBreaking }),
  };
  const remove: AgentTool<typeof deleteInput> = {
    name: 'delete_block',
    description: 'Removes a composed block and its files. Refused while pages use it unless force is true.',
    input: deleteInput,
    permissions: ['settings.content-types'],
    requires: { schemaEditable: true },
    write: true,
    run: (i) => blocks.remove(i.name, i.force === true),
  };
  return [list, get, save, remove];
}
