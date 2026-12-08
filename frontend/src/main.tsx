import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { useAuthStore } from './store/auth.ts'

// Before the first render, not in an effect: StrictMode runs effects twice and
// would check the stored token twice over.
void useAuthStore.getState().restore()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
