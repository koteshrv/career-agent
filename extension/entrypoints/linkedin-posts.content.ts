import { defineContentScript } from 'wxt/utils/define-content-script';
import { postWrapper, readPost } from '../src/lib/jobboards';
import { request } from '../src/lib/messages';
import { installBrand, label } from '../src/lib/brand';

/** A "Save post" button on LinkedIn feed posts, for jobs shared as posts. Reads only the post it is clicked on. */
export default defineContentScript({
  matches: ['https://www.linkedin.com/feed/*', 'https://www.linkedin.com/posts/*'],
  runAt: 'document_idle',
  main() {
    // Class names are hashed; aria-labels (and older data-view-name) are not.
    const ANCHOR = 'button[aria-label="Comment"], button[aria-label="Repost"], a[aria-label="Send"], [data-view-name="feed-comment-button"], [data-view-name="feed-share-button"], [data-view-name="feed-send-as-message-button"]';
    installBrand();
    function inject() {
      for (const native of document.querySelectorAll<HTMLElement>(ANCHOR)) {
        const bar = native.parentElement;
        if (!bar || bar.querySelector('.ca-save-btn')) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ca-save-btn';
        btn.style.marginLeft = '8px';
        label(btn, 'Save post');
        btn.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const post = readPost(postWrapper(btn, document), location.href);
          if (!post) return void label(btn, 'No text found');
          btn.disabled = true;
          try {
            await request({ type: 'QUEUE_JOB', job: post }, 20_000);
            label(btn, 'Saved');
            btn.dataset.done = 'true';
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
