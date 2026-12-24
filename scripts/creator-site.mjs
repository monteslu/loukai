// Copy only the browser runtime. Never publish the checkout, caches or user media.
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { ASSETS } from '../src/main/creator/webgpuAssets.js';
import { WHISPER_MODELS } from '../src/shared/creator/creatorAudio.js';
const out = new URL('../src/offsite/dist/', import.meta.url);
const local = new URL('../static/', import.meta.url);
for (const dir of ['webgpu-assets', 'webgpu-models'])
  await mkdir(new URL(dir, out), { recursive: true });
const files = Object.keys(ASSETS).filter((key) => !key.startsWith('demucs/'));
for (const file of [...files, 'ft-ensemble.js', 'crepe-pitch.js', 'vad-gate.js']) {
  await copyFile(new URL('webgpu/' + file, local), new URL('webgpu-assets/' + file, out));
}
for (const file of ['crepe_tiny.onnx', 'ft_cpu_nodes.json']) {
  await copyFile(new URL('webgpu/' + file, local), new URL('webgpu-models/' + file, out));
}
await copyFile(new URL('loukai-logo.png', local), new URL('icon.png', out));
const routes = [];
function model(path, target) {
  routes.push('/webgpu-models/' + path + ' https://huggingface.co/' + target + ' 302');
}
model('htdemucs.onnx', 'timcsy/demucs-web-onnx/resolve/main/htdemucs_embedded.onnx');
const split = [
  'htdemucs_split_manifest.json',
  ...Array.from({ length: 21 }, (_, i) => 'htdemucs_p' + String(i).padStart(2, '0') + '.onnx'),
];
for (const file of split) model(file, 'monteslu/htdemucs-web-onnx/resolve/main/' + file);
for (const stem of ['drums', 'bass', 'other', 'vocals']) {
  const file = 'htdemucs_ft_' + stem + '_safe16.onnx';
  model(file, 'monteslu/htdemucs-ft-webgpu/resolve/main/' + file);
}
for (const { id } of WHISPER_MODELS) model(id + '/resolve/main/*', id + '/resolve/main/:splat');
await writeFile(new URL('_redirects', out), routes.join('\n') + '\n');
await writeFile(
  new URL('robots.txt', out),
  'User-agent: *\nAllow: /\nSitemap: https://creator.loukai.com/sitemap.xml\n'
);
await writeFile(
  new URL('sitemap.xml', out),
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://creator.loukai.com/</loc></url></urlset>\n'
);
