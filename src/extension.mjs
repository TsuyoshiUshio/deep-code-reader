import { CanvasError, createCanvas, joinSession } from '@microsoft/copilot-sdk/extension';
import manifest from './extension.json' with { type: 'json' };
import { startServer } from './server/server.mjs';
import { ReaderError, workspaceRoot } from './server/workspace.mjs';
import { agentScope } from './server/revision.mjs';

const [declaration] = manifest.canvases;
const servers = new Map();
const key = ({ sessionId, instanceId }) => JSON.stringify([sessionId, instanceId]);

function canvasHandler(run) {
  return async (ctx) => {
    try { return await run(ctx); } catch (error) {
      if (error instanceof ReaderError) throw new CanvasError(error.code, error.message);
      throw error;
    }
  };
}

const actions = {
  open_file: (app, input) => app.focus(input),
  get_selection: (app) => app.getSelection(),
  get_call_graph: (app, input) => app.graph(input.path),
  set_scope: async (app, input) => (await app.setScope(agentScope(input))).view,
};

const session = await joinSession({ canvases: { definitions: [createCanvas({
  ...declaration,
  actions: declaration.actions.map((action) => ({
    ...action,
    handler: canvasHandler(async (ctx) => {
      const instance = servers.get(key(ctx));
      if (!instance) throw new ReaderError('not_found', 'The canvas instance is not open.');
      const { app } = await instance.starting;
      return actions[action.name](app, ctx.input);
    }),
  })),
  open: canvasHandler(async (ctx) => {
    const id = key(ctx);
    const input = ctx.input ?? {};
    const scope = input.pr !== undefined || input.commit !== undefined ? agentScope(input) : undefined;
    const focus = input.path === undefined ? undefined : input;
    let instance = servers.get(id);
    if (!instance) {
      const root = input.root ?? ctx.session?.workingDirectory ?? process.cwd();
      instance = { starting: startServer({ root, scope, focus, send: (message) => session.send(message) }) };
      servers.set(id, instance);
      instance.starting.catch(() => { if (servers.get(id) === instance) servers.delete(id); });
    } else {
      const update = (instance.updating ?? instance.starting).then(async () => {
        const { app } = await instance.starting;
        if (input.root !== undefined && await workspaceRoot(input.root) !== (await app.workspace()).root) {
          await app.setWorkspace(input.root);
        }
        if (scope) await app.setScope(scope);
        if (focus) await app.focus(focus);
      });
      instance.updating = update.catch(() => {});
      await update;
    }
    return { title: declaration.displayName, url: (await instance.starting).url };
  }),
  onClose: async (ctx) => {
    const id = key(ctx);
    const instance = servers.get(id);
    if (!instance) return;
    servers.delete(id);
    const running = await instance.starting.catch(() => null);
    await running?.close();
  },
})] } });
