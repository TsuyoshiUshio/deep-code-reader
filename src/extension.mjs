import { CanvasError, createCanvas, joinSession } from '@microsoft/copilot-sdk/extension';
import manifest from './extension.json' with { type: 'json' };
import { startServer } from './server/server.mjs';
import { ReaderError, workspaceRoot } from './server/workspace.mjs';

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
    let instance = servers.get(id);
    if (!instance) {
      const root = input.root ?? ctx.session?.workingDirectory ?? process.cwd();
      instance = { starting: startServer({ root, focus: input.path === undefined ? undefined : input, send: (message) => session.send(message) }) };
      servers.set(id, instance);
      instance.starting.catch(() => { if (servers.get(id) === instance) servers.delete(id); });
    } else {
      const update = (instance.updating ?? instance.starting).then(async () => {
        const { app } = await instance.starting;
        if (input.root !== undefined && await workspaceRoot(input.root) !== (await app.workspace()).root) {
          await app.setWorkspace(input.root, input.path === undefined ? undefined : input);
        } else if (input.path !== undefined) await app.focus(input);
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
