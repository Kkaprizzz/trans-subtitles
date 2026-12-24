// только для заставки
import '@fontsource/ibm-plex-mono/400.css'
import './fonts'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'

// Линейка и слова на дорожке рисуются на холсте один раз: без готового шрифта там остался бы запасной.
document.fonts.load("500 12px 'IBM Plex Sans Variable'", 'Аа0').finally(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
)
