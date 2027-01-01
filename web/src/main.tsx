import { StrictMode } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { PostHogProvider } from './components/PostHogProvider.tsx'
import { pageFor, pages } from './site.ts'

const root = document.getElementById('root')!
const page = pageFor(window.location.pathname)
const app = (
  <StrictMode>
    <PostHogProvider>
      <App page={page} />
    </PostHogProvider>
  </StrictMode>
)

// A built page arrives with its content. The dev server, or an address like /support/, may not match it.
if (root.dataset.page === page) hydrateRoot(root, app)
else {
  document.title = pages[page].title
  createRoot(root).render(app)
}
