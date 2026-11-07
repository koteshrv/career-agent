import { defineContentScript } from 'wxt/utils/define-content-script';
import { postWrapper, readPost } from '../src/lib/jobboards';
import { request } from '../src/lib/messages';
import { installBrand, label } from '../src/lib/brand';

/**
 * A "Save post" button on LinkedIn feed posts. It reads only the post the user clicks it on: nothing is scrolled, paged
 * or fetched on the user's behalf.
 */
export default defineContentScript({
  matches: ['https://www.linkedin.com/feed/*', 'https://www.linkedin.com/posts/*'],
  runAt: 'document_idle',
  main() {
    const isAction = (el: HTMLElement) => /^(comment|send)\b/.test(`${el.innerText || ''} ${el.getAttribute('aria-label') || ''}`.trim().toLowerCase().replace(/^\s+/, ''));

    installBrand();
    function inject() {
      for (const native of document.querySelectorAll<HTMLElement>('button, [role="button"]')) {
        if (!isAction(native)) continue;
        let bar = native.parentElement;
        for (let up = 0; bar && bar.children.length < 3 && bar.parentElement && up < 3; up++) bar = bar.parentElement;
        if (!bar || bar.children.length < 3 || bar.querySelector('.ca-save-btn')) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ca-save-btn';
        btn.style.marginLeft = '8px';
        label(btn, 'Save post');
        btn.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const post = readPost(postWrapper(btn, document), location.href);
          if (!post) return void (label(btn, 'No text found'));
          btn.disabled = true;
          try {
            await request({ type: 'QUEUE_JOB', job: post }, 20_000);
            label(btn, 'Saved'); btn.dataset.done = 'true';
          } catch {
            label(btn, 'Could not save');
          } finally {
            btn.disabled = false;
          }
        });
        bar.appendChild(btn);
      }
    }

    let scheduled = false;
    new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => ((scheduled = false), inject()), 500);
    }).observe(document.body, { childList: true, subtree: true });
    inject();
  },
});
