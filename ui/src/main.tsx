import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import MarketSession from './MarketSession.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {import.meta.env.VITE_MARKET_GATEWAY === '1' ? <MarketSession /> : <App />}
  </StrictMode>,
)
