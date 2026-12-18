/**
 * Os JWT assinados com o JWT_SECRET levam sempre uma audience que diz para que servem:
 * a sessão do admin (cookie) ou o token de uma instalação da app (Authorization: Bearer).
 */
export const SESSION_AUDIENCE = 'session';
export const DESKTOP_AUDIENCE = 'desktop';

/** O token da app dura muito (a app fica ligada), mas apagar o dispositivo corta-o logo. */
export const DESKTOP_TOKEN_DAYS = 180;
