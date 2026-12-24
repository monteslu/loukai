# Browser Creator

[Creator](https://creator.loukai.com/) runs locally in the browser. Opening a Stem MP4 lets you preview the original, mute vocals on supported five-track files and download the unchanged file. Creating a new file requires a WebGPU-capable device, large model downloads and enough memory to process the audio.

## Deployment

With Node 24 and dependencies installed, run `npm run build:creator-site` from the repository root. Publish only `src/offsite/dist`. The build copies the browser runtime and writes redirects for the supported Hugging Face model files. Keep the isolation headers in `netlify.toml` for threaded WebAssembly.

The standalone project is `loukai-creator` on Netlify under `monteslu`. Verify the linked project before deploying. Use `netlify deploy --no-build --dir src/offsite/dist --site loukai-creator` to preview. Add `--prod` to publish. The main Loukai website is managed separately.

Check that `crossOriginIsolated` is true and that `/webgpu-models/htdemucs_split_manifest.json` resolves to JSON. Test a local five-track file and compare the downloaded bytes to the original.
