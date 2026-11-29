import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import '../index.css'
import { ThemeProvider } from '../components/ThemeProvider'
import { ToastProvider } from '../components/ui/toast'
import { Admin } from './Admin'
import { AdminUserPage } from './AdminUserPage'
import { NotFound } from './NotFound'

/** The owner's admin app, served by ops-api at /admin/ on the dashboard host. Signed in through the ops session only. */
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider defaultTheme="dark" storageKey="careeragent-theme">
      <ToastProvider>
        <BrowserRouter basename="/admin">
          <div className="flex h-dvh flex-col bg-background text-foreground">
            <Routes>
              <Route path="/users/:id" element={<AdminUserPage />} />
              <Route path="/:tab?" element={<Admin />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </div>
        </BrowserRouter>
      </ToastProvider>
    </ThemeProvider>
  </StrictMode>,
)
