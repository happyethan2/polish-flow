import { StrictMode, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { initLogger } from './utils/logger'

// Diagnostic logging (no-op unless ?debug=1). Must run before the app mounts.
initLogger()

const root = createRoot(document.getElementById('root'))

// Dev-only pages (npm run dev): ?dev=audio runs the pipeline harness, ?dev=record records the
// test dataset. Gated on DEV so neither page nor the recordings ever ship in the production build.
const dev = new URLSearchParams(window.location.search).get('dev')
const renderDev = (Page) => root.render(createElement(StrictMode, null, createElement(Page)))
if (import.meta.env.DEV && dev === 'audio') {
  import('./dev/AudioHarness.jsx').then(({ AudioHarness }) => renderDev(AudioHarness))
} else if (import.meta.env.DEV && dev === 'record') {
  import('./dev/Recorder.jsx').then(({ Recorder }) => renderDev(Recorder))
} else {
  root.render(<StrictMode><App /></StrictMode>)
}
