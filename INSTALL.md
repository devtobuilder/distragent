# Install Distragent

Install Git and Node.js 24 or newer. You also need a running local inference server with an OpenAI-compatible endpoint. The Windows desktop shell and built-in GPU pool launchers are optional.

```sh
git clone https://github.com/devtobuilder/distragent.git
cd distragent
npm ci
npm run build
npm start
```

Open [Distragent](http://127.0.0.1:18000). If you downloaded a release source archive, extract it and run the npm commands from its root.

1. Start your inference server. For example, with llama.cpp and a compatible GGUF, run `llama-server -m /path/to/model.gguf --host 127.0.0.1 --port 18080 --alias workbench-code`.
2. Set the `main` node host, port, and model in `server/config.json` to match your runtime. Restart Distragent after changing the configuration.
3. Check **Cluster & Agents** for connectivity and use the project selector to choose a workspace. If the configured default workspace is unavailable, Distragent creates one under `data/workspace`. Set `DISTRAGENT_WORKSPACE` before launch to choose another default.

One endpoint is sufficient for chat. Independent swarm assignments require multiple worker endpoints. The bundled pool launchers target a Windows coordinator and specific Ubuntu workers. Review their paths, addresses, SSH settings, RPC binaries, and model files before using them on another cluster.

## Windows desktop

Run `npm run desktop` after building. To build the Windows x64 shell, run `npm run build:exe`. The shell requires Node.js and a source installation for its backend. Keep the generated executable in its release folder under the checkout or set `DISTRAGENT_ROOT` to the checkout.

To restart from the app, open **Cluster & Agents → Restart Backend** and confirm. This also works from an authenticated remote session while the Windows host and remote tunnel are reachable. Distragent checks for active work, leaves the model servers running, and reconnects the page.

For a frontend update on an older backend that does not yet have this button's API, double-click `Restart-Distragent.cmd` once in the checkout and refresh the app.

## Verify the build

```sh
node --test server/engine/*.test.cjs src/lib/*.test.js benchmark/*.test.cjs
npm run build
```
