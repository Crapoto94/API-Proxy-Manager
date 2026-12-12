import React from 'react'
import ReactDOM from 'react-dom/client'
import { installFailover } from './failover'
import App from './App.tsx'
import './index.css'

// Bascule entre backends (haute disponibilité) : installée avant le premier rendu, donc avant toute requête
installFailover()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
