import * as React from 'react';
import { Dialog } from './dialog';
import { Button } from './button';

type Ask = { title: string; message: string; confirmLabel: string; resolve: (ok: boolean) => void };
let push: ((a: Ask) => void) | null = null;

/** In-page replacement for window.confirm. Needs <ConfirmHost /> mounted once; resolves false if it is not. */
export function confirmDialog(message: string, confirmLabel = 'Confirm', title = 'Are you sure?'): Promise<boolean> {
  return new Promise((resolve) => (push ? push({ title, message, confirmLabel, resolve }) : resolve(false)));
}

export function ConfirmHost() {
  const [ask, setAsk] = React.useState<Ask | null>(null);
  React.useEffect(() => {
    push = (next) => setAsk((prev) => {
      prev?.resolve(false);
      return next;
    });
    return () => { push = null; };
  }, []);
  const done = (ok: boolean) => { ask?.resolve(ok); setAsk(null); };
  return (
    <Dialog open={!!ask} onClose={() => done(false)} title={ask?.title ?? 'Are you sure?'} description={ask?.message} size="sm"
      footer={<><Button onClick={() => done(false)}>Cancel</Button><Button variant="danger" onClick={() => done(true)}>{ask?.confirmLabel}</Button></>} />
  );
}
