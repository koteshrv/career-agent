import asyncio
import logging
import os
import shutil
from typing import Dict, List

logger = logging.getLogger(__name__)

def _get_chrome_executable() -> str | None:
    for path in ["/usr/bin/google-chrome", "/usr/bin/chromium-browser", "/usr/bin/chromium"]:
        if os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    return shutil.which("google-chrome") or shutil.which("chromium")

async def fetch_jds_with_playwright(urls: List[str], timeout_per_url: int = 20) -> Dict[str, str]:
    """
    Launches a single headless Chrome browser instance using Playwright with stealth evasions
    and extracts rendered text from each URL.
    
    Reuses the single browser instance for all URLs in the list, then cleanly shuts down.
    """
    results: Dict[str, str] = {}
    if not urls:
        return results

    try:
        from playwright.async_api import async_playwright
        import playwright_stealth
    except ImportError as e:
        logger.warning(f"Playwright or playwright_stealth not available: {e}")
        return results

    chrome_path = _get_chrome_executable()
    logger.info(f"Starting single headless Chrome session for {len(urls)} URLs (executable: {chrome_path or 'bundled'})...")

    async with async_playwright() as p:
        launch_kwargs = {
            "headless": True,
            "args": [
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-dev-shm-usage",
                "--disable-blink-features=AutomationControlled",
            ]
        }
        if chrome_path:
            launch_kwargs["executable_path"] = chrome_path

        try:
            browser = await p.chromium.launch(**launch_kwargs)
        except Exception as e:
            logger.error(f"Failed to launch headless browser: {e}")
            return results

        try:
            context = await browser.new_context(
                user_agent="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                viewport={"width": 1920, "height": 1080}
            )
            stealth = playwright_stealth.Stealth()

            for url in urls:
                if not url or not url.startswith("http"):
                    continue
                try:
                    page = await context.new_page()
                    await stealth.apply_stealth_async(page)

                    try:
                        await page.goto(url, wait_until="domcontentloaded", timeout=timeout_per_url * 1000)
                        try:
                            await page.wait_for_load_state("networkidle", timeout=7000)
                        except Exception:
                            pass
                    except Exception as nav_err:
                        logger.debug(f"Navigation note for {url}: {nav_err}")

                    # Brief wait for client-side JS hydration (Angular/React)
                    await asyncio.sleep(2)

                    # Extract body text
                    raw_text = await page.inner_text("body")
                    cleaned_text = "\n".join(
                        line.strip() for line in raw_text.splitlines() if line.strip()
                    )
                    
                    if len(cleaned_text) >= 60:
                        results[url] = cleaned_text
                        logger.info(f"Playwright successfully extracted {len(cleaned_text)} chars from {url}")
                    else:
                        logger.warning(f"Playwright extracted only {len(cleaned_text)} chars from {url} (< 60 threshold)")

                    await page.close()
                except Exception as page_err:
                    logger.warning(f"Playwright extraction failed for {url}: {page_err}")

        finally:
            await browser.close()
            logger.info(f"Playwright headless session closed. Successfully fetched {len(results)} of {len(urls)} URLs.")

    return results

def fetch_jds_with_playwright_sync(urls: List[str], timeout_per_url: int = 20) -> Dict[str, str]:
    """Synchronous wrapper for use in worker threads."""
    if not urls:
        return {}
    try:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        return loop.run_until_complete(fetch_jds_with_playwright(urls, timeout_per_url))
    finally:
        try:
            loop.close()
        except Exception:
            pass
