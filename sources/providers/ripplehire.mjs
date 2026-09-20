import { sleep } from "./_http.mjs";

// Helper: parse ripplehire XML response (returns plain array of job objects)
function parseXmlJobs(xml) {
  const jobs = [];
  const jobBlocks = [...xml.matchAll(/<jobVoList>([\s\S]*?)<\/jobVoList>/g)];
  // First match is the outer wrapper, actual job blocks are nested
  for (const block of jobBlocks) {
    const inner = block[1];
    if (!inner.includes('<jobSeq>') && !inner.includes('<jobCode>') && !inner.includes('<reqId>')) continue;
    const get = (tag) => {
      const m = inner.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
      return m ? m[1].trim() : '';
    };
    const id = get('jobSeq') || get('reqId') || get('jobCode') || get('jobId');
    const title = get('jobTitle') || get('title') || 'Unknown Title';
    const location = get('jobLocation') || get('location') || 'Unknown';
    if (id) jobs.push({ id, title, location });
  }
  return jobs;
}

function parseTotalCount(xml) {
  const m = xml.match(/<totalJobCount>(\d+)<\/totalJobCount>/);
  return m ? parseInt(m[1], 10) : 0;
}

export default {
  id: 'ripplehire',
  fetch: async function(entry, ctx) {
    const jobs = [];
    const keywords = entry.keywords && entry.keywords.length > 0 ? entry.keywords : ['*:*'];
    
    const config = entry.ripplehire || {};
    const rawUrl = entry.careers_url || entry.url;
    if (!rawUrl) throw new Error(`Missing careers_url for Ripplehire provider`);
    
    let urlObj;
    try {
      urlObj = new URL(rawUrl);
    } catch (e) {
      throw new Error(`Invalid URL for ripplehire provider: ${rawUrl}`);
    }

    const token = config.token || urlObj.searchParams.get('token');
    if (!token) throw new Error(`Missing 'token' in config or careers_url for Ripplehire: ${rawUrl}`);

    const baseUrl = urlObj.origin;
    const apiUrl = `${baseUrl}/candidate/candidatejobsearch`;
    const seen = new Set();

    for (const keyword of keywords) {
      let page = 0;
      let totalCount = null; // discovered on first page

      while (true) {
        const searchParam = keyword === '*:*' ? '*:*' : keyword;
        const bodyObj = {
          page,
          search: searchParam,
          token,
          source: "CAREERSITE",
          pagesize: 10
        };
        const bodyStr = `careerSiteUrlParams=${encodeURIComponent(JSON.stringify(bodyObj))}&lang=en`;

        let pageJobs = [];
        let fetchedTotal = 0;

        try {
          const res = await fetch(apiUrl, {
            method: 'POST',
            headers: {
              'accept': 'application/xml, application/json, */*',
              'content-type': 'application/x-www-form-urlencoded; charset=UTF-8'
            },
            body: bodyStr,
            signal: ctx?.signal
          });

          if (!res.ok) break;

          const ct = res.headers.get('content-type') || '';
          const text = await res.text();

          if (ct.includes('xml') || text.trimStart().startsWith('<')) {
            // XML response (e.g. LTIMindtree, Mphasis)
            pageJobs = parseXmlJobs(text);
            fetchedTotal = parseTotalCount(text);
          } else {
            // JSON response
            let data;
            try { data = JSON.parse(text); } catch { break; }
            const dataObj = data?.data || data;
            const rawList = dataObj?.jobVoList || dataObj?.candidateJobDTO || dataObj?.candidateJobFilterDTO || [];
            fetchedTotal = dataObj?.totalJobCount || dataObj?.totalJobs || rawList.length;
            for (const job of rawList) {
              const id = String(job.reqId || job.jobId || job.jobSeq || '');
              const title = job.title || job.jobTitle || 'Unknown Title';
              const location = job.location || job.jobLocation || job.locations || 'Unknown';
              if (id) pageJobs.push({ id, title, location });
            }
          }
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          break;
        }

        if (pageJobs.length === 0) break;
        if (totalCount === null) totalCount = fetchedTotal || pageJobs.length;

        for (const job of pageJobs) {
          if (seen.has(job.id)) continue;
          seen.add(job.id);
          jobs.push({
            title: job.title,
            url: `${baseUrl}/candidate/?token=${token}&lang=en&source=CAREERSITE#detail/job/${job.id}`,
            id: job.id,
            location: job.location,
          });
        }

        if (ctx?.maxJobs && jobs.length >= ctx.maxJobs) {
          return jobs.slice(0, ctx.maxJobs);
        }

        if (pageJobs.length < 10) break;
        page++;

        if (ctx?.maxPages && page >= ctx.maxPages) break;
        if (totalCount && jobs.length >= totalCount) break;

        await sleep(250, ctx);
      }
    }
    return jobs;
  }
};
