import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './i18n';
import './Styles/Global.scss';
import App from './App';
import { ThemeProvider } from './Contexts/Theme_Context';
import { AuthProvider } from './Contexts/Auth_Context';
import { AlertProvider } from './Contexts/Alert_Context';
import { ConfirmProvider } from './Contexts/Confirm_Context';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <ThemeProvider>
        <AlertProvider>
          <ConfirmProvider>
            <AuthProvider>
              <App />
            </AuthProvider>
          </ConfirmProvider>
        </AlertProvider>
      </ThemeProvider>
    </BrowserRouter>
  </StrictMode>,
);
