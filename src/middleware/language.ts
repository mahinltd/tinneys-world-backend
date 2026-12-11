import type { NextFunction, Request, Response } from 'express';
import { resolveLanguage } from '../config/i18n';

export function languageMiddleware(req: Request, res: Response, next: NextFunction) {
  const queryLang = typeof req.query.lang === 'string' ? req.query.lang : undefined;
  const headerLang = req.headers['accept-language'];
  const lang = resolveLanguage(queryLang || headerLang);
  req.lang = lang;
  res.setHeader('Content-Language', lang);

  // Extract cart/guest session header for guest cart & recently-viewed persistence
  const sessionId = req.headers['x-cart-session'] || req.cookies?.tw_cart_session;
  if (typeof sessionId === 'string' && sessionId.trim()) {
    req.cartSessionId = sessionId.trim().slice(0, 128);
  }
  next();
}
