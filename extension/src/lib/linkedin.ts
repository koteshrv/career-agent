/** Content-script side: puts a note into LinkedIn's connection or message box. It never presses Send. */
import { CONNECT_LIMIT, fitNote, greet, personName } from './referral';

export interface NoteFill { filled: boolean; where?: 'invite' | 'message'; name?: string; message: string }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setText(el: HTMLElement, text: string) {
  el.focus();
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
    set ? set.call(el, text) : (el.value = text);
  } else {
    document.execCommand('selectAll', false);
    document.execCommand('insertText', false, text);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export async function fillLinkedInNote(doc: Document, text: string): Promise<NoteFill> {
  const dialog = doc.querySelector<HTMLElement>('[role="dialog"], .artdeco-modal');
  let box = dialog?.querySelector<HTMLTextAreaElement>('textarea');
  // The connect dialog first offers "Add a note"; opening it is a click the person would make.
  if (dialog && !box) {
    dialog.querySelector<HTMLElement>('button[aria-label*="Add a note" i]')?.click();
    await wait(400);
    box = dialog.querySelector<HTMLTextAreaElement>('textarea') ?? undefined;
  }
  if (dialog && box) {
    const name = personName(dialog.querySelector('h1, h2, [id*="modal" i]')?.textContent ?? '');
    const max = Number(box.getAttribute('maxlength')) || CONNECT_LIMIT;
    const note = fitNote(greet(text, name.split(' ')[0]), max);
    setText(box, note);
    return { filled: true, where: 'invite', name, message: note };
  }
  const editor = doc.querySelector<HTMLElement>('.msg-form__contenteditable[contenteditable="true"], .msg-form [role="textbox"][contenteditable="true"]');
  if (editor) {
    const name = personName(doc.querySelector('.msg-overlay-bubble-header__title, .msg-entity-lockup__entity-title, h1')?.textContent ?? '');
    const msg = greet(text, name.split(' ')[0]);
    setText(editor, msg);
    return { filled: true, where: 'message', name, message: msg };
  }
  return { filled: false, message: 'Open the Connect box (choose Add a note) or a message window on LinkedIn, then press Fill again.' };
}
