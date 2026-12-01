import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import App from './App'
import { SettingsProvider } from './context/SettingsContext'
import { AlertConfigProvider } from './context/AlertConfigContext'
import './index.css'

/**
 * `MemoryRouter`, not `BrowserRouter`: the App is served inside a Cribl platform iframe, where
 * Safari blocks the History API writes a path-based router makes. Routing therefore lives in
 * memory only — there is no URL to deep-link or restore from, which is also why anything that
 * must survive a reload (settings, dragged node positions) goes to the KV store.
 */
const container = document.getElementById('root')
if (!container) throw new Error('Root element #root is missing from index.html')

createRoot(container).render(
  <StrictMode>
    <MemoryRouter>
      <SettingsProvider>
        <AlertConfigProvider>
          <App />
        </AlertConfigProvider>
      </SettingsProvider>
    </MemoryRouter>
  </StrictMode>,
)
