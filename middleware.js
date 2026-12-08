export const config = {
  matcher: '/:path*',
};

const META_PIXEL_ID = '2095663997778734';
const META_CAPI_ACCESS_TOKEN = process.env.META_CAPI_ACCESS_TOKEN || '';
const META_CAPI_TEST_EVENT_CODE = process.env.META_CAPI_TEST_EVENT_CODE || '';
const GA4_MEASUREMENT_ID = process.env.GA4_MEASUREMENT_ID || '';
const GA4_API_SECRET = process.env.GA4_API_SECRET || '';

function ga4EventName(deviceType, redirectCase) {
  const eventNames = {
    android_intent: 'youtube_redirect_android_intent',
    ios_universal_redirect: 'youtube_redirect_ios_universal',
    desktop_youtube_redirect: 'youtube_redirect_desktop',
    instagram_ios_fallback_link: 'youtube_click_ios_instagram',
    facebook_ios_video_link: 'youtube_click_ios_facebook',
  };
  return eventNames[redirectCase] || `youtube_redirect_${deviceType}`;
}

function metaPixelMarkup(video, deviceType, redirectCase, linkPath) {
  if (!/^\d+$/.test(META_PIXEL_ID)) return '';

  const eventData = JSON.stringify({
    content_name: video.title,
    content_ids: [video.id],
    content_type: 'video',
    device_type: deviceType,
    redirect_case: redirectCase,
    link_path: linkPath,
  }).replace(/</g, '\\u003c');

  return `<script>
    !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
    n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
    n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
    t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}
    (window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
    fbq('init','${META_PIXEL_ID}');
    document.addEventListener('click',function(event){
      var link=event.target.closest('a[data-meta-view]');
      if(link) fbq('track','ViewContent',${eventData});
    });
  </script>`;
}

function ga4Markup(video, deviceType, redirectCase, linkPath) {
  if (!/^G-[A-Z0-9]+$/i.test(GA4_MEASUREMENT_ID) || !GA4_API_SECRET) return '';

  const eventData = JSON.stringify({
    video_id: video.id,
    device_type: deviceType,
    redirect_case: redirectCase,
    link_path: linkPath,
  }).replace(/</g, '\\u003c');

  return `<script>
    document.addEventListener('click',function(event){
      var link=event.target.closest('a[data-meta-view]');
      if(!link) return;
      var payload=${eventData};
      payload.page_location=window.location.href;
      var body=new Blob([JSON.stringify(payload)],{type:'application/json'});
      if(!navigator.sendBeacon('/_analytics/click',body)){
        fetch('/_analytics/click',{method:'POST',body:body,keepalive:true,credentials:'same-origin'}).catch(function(){});
      }
    });
  </script>`;
}

function getCookie(request, name) {
  const cookieHeader = request.headers.get('cookie') || '';
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match ? match[1] : undefined;
}

async function sendMetaCapiEvent(request, event, video, deviceType, redirectCase) {
  if (!META_CAPI_ACCESS_TOKEN) return;

  const userAgent = request.headers.get('user-agent') || '';
  if (/bot|crawler|spider|facebookexternalhit|facebot|twitterbot|slackbot|telegrambot/i.test(userAgent)) return;

  const url = new URL(request.url);
  const userData = { client_user_agent: userAgent };
  const fbp = getCookie(request, '_fbp');
  const fbc = getCookie(request, '_fbc');
  if (fbp) userData.fbp = fbp;
  if (fbc) userData.fbc = fbc;

  const eventData = {
    event_name: 'ViewContent',
    event_time: Math.floor(Date.now() / 1000),
    action_source: 'website',
    event_source_url: url.toString(),
    user_data: userData,
    custom_data: {
      content_name: video?.title || 'YouTube link',
      ...(video?.id ? { content_ids: [video.id], content_type: 'video' } : {}),
      device_type: deviceType,
      redirect_case: redirectCase,
      link_path: url.pathname,
    },
  };

  const payload = { data: [eventData] };
  if (META_CAPI_TEST_EVENT_CODE) payload.test_event_code = META_CAPI_TEST_EVENT_CODE;

  const sendPromise = fetch(`https://graph.facebook.com/v25.0/${META_PIXEL_ID}/events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${META_CAPI_ACCESS_TOKEN}`,
    },
    body: JSON.stringify(payload),
  }).then(async (response) => {
    if (!response.ok) {
      console.error('Meta Conversions API returned an error:', response.status, await response.text());
    }
  }).catch((error) => {
    console.error('Meta Conversions API request failed:', error);
  });

  if (event && typeof event.waitUntil === 'function') {
    event.waitUntil(sendPromise);
  } else {
    await sendPromise;
  }
}

function getGA4ClientId(request) {
  const gaCookie = getCookie(request, '_ga');
  const match = gaCookie && gaCookie.match(/^GA\d+\.\d+\.(\d+\.\d+)$/);
  return match ? match[1] : crypto.randomUUID();
}

async function sendGA4Event(request, event, video, deviceType, redirectCase, source = {}) {
  if (!GA4_MEASUREMENT_ID || !GA4_API_SECRET) return;

  const userAgent = request.headers.get('user-agent') || '';
  if (/bot|crawler|spider|facebookexternalhit|facebot|twitterbot|slackbot|telegrambot/i.test(userAgent)) return;

  const url = new URL(request.url);
  const payload = {
    client_id: getGA4ClientId(request),
    events: [{
      name: ga4EventName(deviceType, redirectCase),
      params: {
        video_id: video.id,
        device_type: deviceType,
        redirect_case: redirectCase,
        link_path: source.linkPath || url.pathname,
        page_location: source.pageLocation || url.toString(),
        session_id: Math.floor(Date.now() / 1000),
        engagement_time_msec: 1,
      },
    }],
  };

  const endpoint = new URL('https://www.google-analytics.com/mp/collect');
  endpoint.searchParams.set('measurement_id', GA4_MEASUREMENT_ID);
  endpoint.searchParams.set('api_secret', GA4_API_SECRET);
  const sendPromise = fetch(endpoint.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }).then(async (response) => {
    if (!response.ok) {
      console.error('GA4 Measurement Protocol returned an error:', response.status, await response.text());
    }
  }).catch((error) => {
    console.error('GA4 Measurement Protocol request failed:', error);
  });

  if (event && typeof event.waitUntil === 'function') {
    event.waitUntil(sendPromise);
  } else {
    await sendPromise;
  }
}

async function handleGA4ButtonClick(request, event) {
  const requestUrl = new URL(request.url);
  if (requestUrl.pathname !== '/_analytics/click' || request.method !== 'POST') return null;
  if (request.headers.get('origin') !== requestUrl.origin) {
    return new Response(null, { status: 403, headers: { 'cache-control': 'no-store' } });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(null, { status: 400, headers: { 'cache-control': 'no-store' } });
  }
  if (!body || typeof body !== 'object') {
    return new Response(null, { status: 400, headers: { 'cache-control': 'no-store' } });
  }

  const allowedCases = new Set(['instagram_ios_fallback_link', 'facebook_ios_video_link']);
  const videoId = typeof body.video_id === 'string' ? body.video_id : '';
  const linkPath = typeof body.link_path === 'string' ? body.link_path : '';
  const redirectCase = typeof body.redirect_case === 'string' ? body.redirect_case : '';
  const pageLocation = typeof body.page_location === 'string' ? body.page_location : '';
  let sourceUrl;
  try {
    sourceUrl = new URL(pageLocation);
  } catch {
    return new Response(null, { status: 400, headers: { 'cache-control': 'no-store' } });
  }

  if (!/^[\w-]{11}$/.test(videoId)
    || !allowedCases.has(redirectCase)
    || !linkPath.startsWith('/')
    || linkPath.startsWith('//')
    || sourceUrl.origin !== requestUrl.origin
    || (sourceUrl.pathname.replace(/\/+$/, '') || '/') !== linkPath) {
    return new Response(null, { status: 400, headers: { 'cache-control': 'no-store' } });
  }

  await sendGA4Event(
    request,
    event,
    { id: videoId },
    'ios',
    redirectCase,
    { linkPath, pageLocation: sourceUrl.toString() },
  );
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}

const VIDEOS = {
  '/sigfig/ep1': {
    id: '6u5QBmIT9wY',
    title: 'Significant Figures — GCSE Maths Walkthrough | Risolvo',
    description: 'Watch the step-by-step GCSE Maths walkthrough on Significant Figures on YouTube.',
  },
  '/estimation/ep2': {
    id: 'hYG_I-CgfLQ',
    title: 'Estimation Made Easy — GCSE Maths Walkthrough | Risolvo',
    description: 'Watch the step-by-step GCSE Maths walkthrough on Estimation on YouTube.',
  },
  '/sigfig/trailing-zeros': {
    id: '8qr8mw7VwcM',
    title: 'Significant Figures: The Trailing Zero Problem | Risolvo',
    description: 'Master the trailing zero problem in GCSE Maths Significant Figures.',
  },
  '/error-intervals': {
    id: 'gQrNCJL3bvc',
    title: 'Error Intervals — GCSE Maths Walkthrough | Risolvo',
    description: 'Watch the step-by-step GCSE Maths walkthrough on Error Intervals on YouTube.',
  },
  '/bounds': {
    id: 'pU5hd98szEI',
    title: 'Bounds in Calculations — GCSE Maths Walkthrough | Risolvo',
    description: 'Learn how to solve upper and lower bounds in GCSE Maths calculations.',
  },
  '/surds/simplifying': {
    id: 'FGoVDExhaIA',
    title: 'Simplifying Surds — GCSE Maths Walkthrough | Risolvo',
    description: 'Step-by-step GCSE Maths walkthrough on simplifying surds.',
  },
  '/surds/adding-subtracting': {
    id: '_OSzPiSjn30',
    title: 'Adding and Subtracting Surds — GCSE Maths Walkthrough | Risolvo',
    description: 'Learn how to add and subtract surds for GCSE Maths.',
  },
  '/surds/expanding-brackets': {
    id: '22T1mKQrbf8',
    title: 'Expanding Brackets with Surds — GCSE Maths Walkthrough | Risolvo',
    description: 'Step-by-step GCSE Maths walkthrough on expanding brackets with surds.',
  },
  '/surds/rationalising': {
    id: 'WVWZ3GauFgo',
    title: 'Rationalising the Denominator — GCSE Maths Walkthrough | Risolvo',
    description: 'Master rationalising the denominator for GCSE Maths.',
  },
  '/quadratics/intro': {
    id: 'EFzuUALejXY',
    title: 'Introduction to Quadratic Expressions | Risolvo',
    description: 'Step-by-step GCSE Maths introduction to quadratic expressions.',
  },
  '/quadratics/factorising-a1': {
    id: 'CdLxA-gTdOE',
    title: 'Factorising Quadratics When a = 1 | Risolvo',
    description: 'Learn how to factorise quadratic expressions when a = 1.',
  },
  '/quadratics/factorising-a-not-1': {
    id: 'W_lf8d02eAs',
    title: 'Factorising Quadratics When a Is Not 1 | Risolvo',
    description: 'Step-by-step method for factorising quadratics when a is not 1.',
  },
  '/shorts/ep1': {
    id: '65S0LRp9rpY',
    type: 'short',
    title: 'GCSE Maths Quick Tip #1 | Risolvo',
    description: 'Quick GCSE Maths revision tip from Risolvo on YouTube Shorts.',
  },
  '/shorts/ep2': {
    id: '8HtDonrzq-0',
    type: 'short',
    title: 'GCSE Maths Quick Tip #2 | Risolvo',
    description: 'Quick GCSE Maths revision tip from Risolvo on YouTube Shorts.',
  },
};

export default async function middleware(request, event) {
  const url = new URL(request.url);
  const cleanPath = url.pathname.replace(/\/+$/, '') || '/';
  const ua = request.headers.get('user-agent') || '';

  const ga4ClickResponse = await handleGA4ButtonClick(request, event);
  if (ga4ClickResponse) return ga4ClickResponse;

  // Keep named Risolvo links, and also accept generic YouTube URLs by ID:
  // /watch?v=VIDEO_ID, /shorts/VIDEO_ID, or /VIDEO_ID.
  let video = VIDEOS[cleanPath];
  let genericPath = null;
  if (!video) {
    const watchId = cleanPath === '/watch' ? url.searchParams.get('v') : null;
    const shortsMatch = cleanPath.match(/^\/shorts\/([\w-]{11})$/);
    const idMatch = cleanPath.match(/^\/([\w-]{11})$/);
    const id = watchId || shortsMatch?.[1] || idMatch?.[1];
    if (id && /^[\w-]{11}$/.test(id)) {
      const isShort = Boolean(shortsMatch);
      video = {
        id,
        type: isShort ? 'short' : undefined,
        title: 'Watch on YouTube | Risolvo',
        description: 'Watch this video on YouTube.',
      };
      if (cleanPath === '/watch') {
        genericPath = `watch${url.search}`;
      } else if (isShort) {
        genericPath = `shorts/${id}${url.search}`;
      } else {
        const searchParams = new URLSearchParams(url.searchParams);
        searchParams.set('v', id);
        genericPath = `watch?${searchParams.toString()}`;
      }
    }
  }
  if (!video) {
    return Response.redirect('https://www.youtube.com/@Risolvo?sub_confirmation=1', 302);
  }

  const isShort = video.type === 'short';
  const youtubePath = genericPath || (isShort ? `shorts/${video.id}` : `watch?v=${video.id}`);
  const universalUrl = genericPath
    ? `https://www.youtube.com/${youtubePath}`
    : (isShort
      ? `https://www.youtube.com/shorts/${video.id}`
      : `https://youtu.be/${video.id}`);
  const desktopUrl = `https://www.youtube.com/${youtubePath}`;

  // 1. Social link-preview crawlers get Open Graph HTML
  if (/facebookexternalhit|Facebot|Twitterbot|WhatsApp|LinkedInBot|Slackbot|TelegramBot/i.test(ua)) {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${video.title}</title>
  <meta property="og:type" content="video.other">
  <meta property="og:title" content="${video.title}">
  <meta property="og:description" content="${video.description}">
  <meta property="og:url" content="https://watch.risolvo.co.uk${cleanPath}">
  <meta property="og:image" content="https://i.ytimg.com/vi/${video.id}/maxresdefault.jpg">
</head>
<body></body>
</html>`;
    return new Response(html, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'vary': 'User-Agent',
      },
    });
  }

  // 2. Android devices -> Direct server-side 302 to Android Intent URI
  if (/android/i.test(ua)) {
    await sendGA4Event(request, event, video, 'android', 'android_intent');
    await sendMetaCapiEvent(request, event, video, 'android', 'android_intent');
    const fallback = encodeURIComponent(desktopUrl);
    const intentUrl = `intent://www.youtube.com/${youtubePath}#Intent;package=com.google.android.youtube;scheme=https;S.browser_fallback_url=${fallback};end`;
    return new Response(null, {
      status: 302,
      headers: {
        'Location': intentUrl,
        'Vary': 'User-Agent',
        'Cache-Control': 'no-store',
      },
    });
  }

  // 3. iOS devices
  if (/iPhone|iPad|iPod/i.test(ua)) {
    const isInstagram = /Instagram/i.test(ua);
    const isFacebookInApp = /FBAN|FBAV/i.test(ua);

    // 3a. Instagram iOS -> Verified automatic vnd.youtube:// handoff
    if (isInstagram) {
      const appScheme = `vnd.youtube://www.youtube.com/${youtubePath}`;
      const pixelMarkup = metaPixelMarkup(video, 'ios', 'instagram_ios_fallback_link', cleanPath);
      const analyticsMarkup = ga4Markup(video, 'ios', 'instagram_ios_fallback_link', cleanPath);
      const instaHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${video.title}</title>
  ${pixelMarkup}
  ${analyticsMarkup}
  <script>
    window.location.href = "${appScheme}";
    setTimeout(function() {
      if (!document.hidden) {
        window.location.replace("${universalUrl}");
      }
    }, 1500);
  </script>
</head>
<body style="font-family:-apple-system,sans-serif;text-align:center;padding:48px 20px;">
  <p>Opening YouTube…</p>
  <p><a data-meta-view href="${universalUrl}">Tap here to open in YouTube</a></p>
</body>
</html>`;
      return new Response(instaHtml, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'vary': 'User-Agent',
        },
      });
    }

    // 3b. Facebook iOS -> Universal Link tap-card (triggers native YouTube app on tap)
    if (isFacebookInApp) {
      const thumbUrl = `https://i.ytimg.com/vi/${video.id}/maxresdefault.jpg`;
      const pixelMarkup = metaPixelMarkup(video, 'ios', 'facebook_ios_video_link', cleanPath);
      const analyticsMarkup = ga4Markup(video, 'ios', 'facebook_ios_video_link', cleanPath);
      const fbHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${video.title}</title>
  ${pixelMarkup}
  ${analyticsMarkup}
</head>
<body style="margin:0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#0f0f0f;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px;box-sizing:border-box;">
  <div style="max-width:400px;width:100%;text-align:center;">
    <a data-meta-view href="${universalUrl}" style="display:block;position:relative;border-radius:14px;overflow:hidden;box-shadow:0 12px 32px rgba(0,0,0,0.5);text-decoration:none;">
      <img src="${thumbUrl}" alt="${video.title}" style="width:100%;display:block;">
      <div style="position:absolute;inset:0;background:rgba(0,0,0,0.28);display:flex;align-items:center;justify-content:center;">
        <div style="width:68px;height:48px;background:#ff0000;border-radius:12px;display:flex;align-items:center;justify-content:center;">
          <div style="width:0;height:0;border-top:10px solid transparent;border-bottom:10px solid transparent;border-left:18px solid #fff;margin-left:4px;"></div>
        </div>
      </div>
    </a>
    <h1 style="font-size:18px;line-height:1.35;margin:20px 0 16px;font-weight:600;">${video.title}</h1>
    <a data-meta-view href="${universalUrl}" style="display:block;padding:15px 24px;background:#ff0000;color:#fff;text-decoration:none;border-radius:10px;font-weight:600;font-size:16px;">Watch in YouTube App</a>
  </div>
</body>
</html>`;
      return new Response(fbHtml, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'vary': 'User-Agent',
        },
      });
    }

    // 3c. Standard iOS Safari / Chrome -> Direct 302 to Apple Universal Link
    await sendGA4Event(request, event, video, 'ios', 'ios_universal_redirect');
    await sendMetaCapiEvent(request, event, video, 'ios', 'ios_universal_redirect');
    return Response.redirect(universalUrl, 302);
  }

  // 4. Desktop browsers -> Standard YouTube watch or shorts page
  await sendGA4Event(request, event, video, 'desktop', 'desktop_youtube_redirect');
  await sendMetaCapiEvent(request, event, video, 'desktop', 'desktop_youtube_redirect');
  return Response.redirect(desktopUrl, 302);
}
