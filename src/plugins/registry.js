// src/plugins/registry.js — minimal plugin registry. Pure JS: no DOM, no
// MapLibre, no window. Plugins are (patch, env) => { id, overlayRGBA?, particles? }.

import { landformsPlugin } from './landforms.js';

const plugins = new Map();

export function register(plugin) {
  if (!plugin || typeof plugin.id !== 'string' || typeof plugin.run !== 'function') {
    throw new Error('plugin must be { id, run(patch, env) }');
  }
  plugins.set(plugin.id, plugin);
  return plugin;
}

export function get(id) {
  return plugins.get(id);
}

export function list() {
  return [...plugins.values()];
}

export function run(id, patch, env) {
  const plugin = plugins.get(id);
  if (!plugin) throw new Error(`unknown plugin: ${id}`);
  return plugin.run(patch, env);
}

// Built-in landform overlay (Milestone 3).
register({ id: 'landforms', run: landformsPlugin });