import type { NextFunction, Request, RequestHandler, Response } from 'express';

let customWebhookDelegate: RequestHandler | null = null;

export function registerStripeWebhookDelegate(handler: RequestHandler): void {
  customWebhookDelegate = handler;
}

export function createWorkspaceWebhookHandler(): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!Buffer.isBuffer(req.body)) {
      res.status(400).json({ error: 'Expected raw Buffer body before express.json()' });
      return;
    }
    if (customWebhookDelegate) {
      await customWebhookDelegate(req, res, next);
      return;
    }
    res.status(200).json({ received: true, mode: 'bootstrap_noop' });
  };
}
