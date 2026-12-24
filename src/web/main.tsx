import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { App } from './app.tsx'
import { Boundary } from './ui/Boundary.tsx'
import { queryClient } from './data/client.ts'
import './styles/app.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Boundary what="Control"><App /></Boundary>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
