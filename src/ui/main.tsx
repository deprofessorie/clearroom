import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { strings } from '../strings/en'
import { App } from './App'

document.title = strings.appName

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)