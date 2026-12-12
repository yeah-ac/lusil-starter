// Page-to-page feel: the loading state, and the photo that travels between its
// tile and the photo page. Layout.astro inlines this into <head> so the
// pageswap/pagereveal listeners exist before the first frame. Styles live in
// global.css ("Page transitions" and "Navigation loading state").
//
// How the photo travels (browsers with cross-document view transitions):
//  - Nothing carries a view-transition-name in the markup. When a page is left
//    (pageswap) the one element that should travel is named "photo", and the
//    page being revealed (pagereveal) names its counterpart, so there is only ever
//    one pair to capture and names can't collide.
//  - Gallery -> photo: the tile (or the launch frame below) pairs with the photo
//    page's frame (#photo-hero). Photo -> gallery: the frame pairs with the tile,
//    found by slug once the gallery is scrolled back to where it was.
//  - The click starts the motion at once: the photo lifts out of its tile and
//    flies to where the photo page will show it, over a backdrop of the photo's
//    colour, while the page loads. The view transition then carries on from
//    wherever it has got to.
(function () {
  var root = document.documentElement;
  var NAME = 'photo';
  var STATE_KEY = 'gallery:vt';
  var PHOTO_LINK = 'a[data-photo-slug][href*="/photo/"]';
  var reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  // Kept in step with --vt-spring in global.css.
  var SPRING = 'linear(0, 0.0114 2.1%, 0.0865 6.2%, 0.2017 10.4%, 0.3319 14.6%, 0.4611 18.8%, ' +
    '0.5797 22.9%, 0.6828 27.1%, 0.7687 31.2%, 0.8377 35.4%, 0.8914 39.6%, 0.9317 43.8%, ' +
    '0.961 47.9%, 0.9815 52.1%, 0.9951 56.2%, 1.0036 60.4%, 1.0084 64.6%, 1.0106 68.8%, ' +
    '1.0111 72.9%, 1.0105 77.1%, 1.0094 81.2%, 1.008 85.4%, 1.0065 89.6%, 1.0051 93.8%, 1)';
  var FLIGHT_MS = 520;

  var named = [];
  var launch = null;
  var pending = null;
  var loadingLink = null;
  var timer = 0;

  function readState() {
    try {
      var raw = sessionStorage.getItem(STATE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      return null;
    }
  }

  function writeState(state) {
    try {
      if (state) sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
      else sessionStorage.removeItem(STATE_KEY);
    } catch (error) {
      // Without session storage the pages just crossfade.
    }
  }

  function photoSlugFromPath(pathname) {
    var match = /^\/photo\/([^/]+)\/?$/.exec(pathname);
    if (!match) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch (error) {
      return match[1];
    }
  }

  function hero() {
    return document.getElementById('photo-hero');
  }

  function heroSlug() {
    var frame = hero();
    return frame ? frame.getAttribute('data-photo-slug') : null;
  }

  function setName(element) {
    element.style.viewTransitionName = NAME;
    named.push(element);
  }

  function clearNames() {
    for (var i = 0; i < named.length; i++) named[i].style.viewTransitionName = '';
    named = [];
  }

  function onScreen(element) {
    var rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      rect.bottom > 0 && rect.right > 0 &&
      rect.top < window.innerHeight && rect.left < window.innerWidth;
  }

  // The box that travels for a link: the whole tile, or the thumbnail of a
  // search result or map popup.
  function imageBox(link) {
    if (link.classList.contains('gallery-link')) return link;
    return link.querySelector('.search-thumb-shell, picture, img');
  }

  function findTile(slug) {
    var selector = PHOTO_LINK.replace('[data-photo-slug]', '[data-photo-slug="' + CSS.escape(slug) + '"]');
    var search = document.getElementById('search-container');
    var scopes = search && !search.hidden ? [search, document] : [document];
    for (var s = 0; s < scopes.length; s++) {
      var links = scopes[s].querySelectorAll(selector);
      for (var i = 0; i < links.length; i++) {
        if (links[i].classList.contains('photo-nav')) continue;
        var box = imageBox(links[i]);
        if (box && onScreen(box)) return box;
      }
    }
    return null;
  }

  // Where the photo page will put its frame, worked out from this page: the same
  // header and container, and the hero tokens in global.css/themes.css.
  function heroRect(ratio) {
    var main = document.querySelector('.main');
    if (!main) return null;
    var style = getComputedStyle(main);
    var box = main.getBoundingClientRect();
    var padLeft = parseFloat(style.paddingLeft) || 0;
    var padRight = parseFloat(style.paddingRight) || 0;
    var probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;top:0;left:0;width:0;visibility:hidden;pointer-events:none;' +
      'height:var(--hero-max-h);margin-top:var(--hero-pad-top,0px)';
    document.body.appendChild(probe);
    var maxHeight = probe.offsetHeight;
    var padTop = parseFloat(getComputedStyle(probe).marginTop) || 0;
    probe.remove();
    if (!maxHeight) return null;
    var available = box.width - padLeft - padRight;
    var width = Math.min(available, maxHeight * ratio);
    return {
      left: box.left + padLeft + (available - width) / 2,
      top: box.top + window.scrollY + (parseFloat(style.paddingTop) || 0) + padTop,
      width: width,
      height: width / ratio,
    };
  }

  // The part of an <img> the photo actually fills (search thumbnails are
  // letterboxed with object-fit: contain).
  function shownRect(img) {
    var rect = img.getBoundingClientRect();
    if (getComputedStyle(img).objectFit !== 'contain') return rect;
    var ratio = img.naturalWidth / img.naturalHeight;
    var width = rect.width;
    var height = rect.height;
    if (width / height > ratio) width = height * ratio;
    else height = width / ratio;
    return {
      left: rect.left + (rect.width - width) / 2,
      top: rect.top + (rect.height - height) / 2,
      width: width,
      height: height,
    };
  }

  // The photo page's background for a photo whose main colour is rgb: that
  // colour taken down to a fixed darkness. Kept in step with pageTone() in
  // pages/photo/[id].astro.
  function pageTone(rgb) {
    function linear(channel) {
      var value = channel / 255;
      return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
    }
    var base = [5, 7, 11];
    for (var amount = 1; amount > 0.05; amount -= 0.01) {
      var tone = [0, 1, 2].map(function (i) {
        return Math.round(base[i] + (rgb[i] - base[i]) * amount);
      });
      if (0.2126 * linear(tone[0]) + 0.7152 * linear(tone[1]) + 0.0722 * linear(tone[2]) <= 0.02) {
        return 'rgb(' + tone.join(' ') + ')';
      }
    }
    return 'rgb(5 7 11)';
  }

  function px(rect) {
    return {
      left: rect.left + 'px',
      top: rect.top + 'px',
      width: rect.width + 'px',
      height: rect.height + 'px',
    };
  }

  function startLaunch(link) {
    if (reduceMotion && reduceMotion.matches) return false;
    if (typeof Element.prototype.animate !== 'function') return false;
    var img = link.querySelector('img.preview-image, img.search-thumb-img, picture img');
    if (!img || !img.complete || !img.naturalWidth) return false;

    var to = heroRect(img.naturalWidth / img.naturalHeight);
    if (!to) return false;
    var from = shownRect(img);

    var layer = document.createElement('div');
    layer.className = 'photo-launch';
    layer.setAttribute('aria-hidden', 'true');
    // Tiles and search thumbnails sit on the photo's main colour.
    var tone = getComputedStyle(imageBox(link) || link).backgroundColor;
    var channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(tone || '');
    if (channels) {
      layer.style.setProperty('--launch-tone', tone);
      layer.style.setProperty('--launch-bg', pageTone([+channels[1], +channels[2], +channels[3]]));
    }

    var backdrop = document.createElement('div');
    backdrop.className = 'photo-launch-backdrop';
    var frame = document.createElement('div');
    frame.className = 'photo-launch-frame';
    var picture = img.closest('picture');
    var copy = (picture || img).cloneNode(true);
    var copyImg = copy.tagName === 'IMG' ? copy : copy.querySelector('img');
    if (copyImg) {
      copyImg.removeAttribute('loading');
      copyImg.decoding = 'sync';
    }
    frame.appendChild(copy);
    layer.appendChild(backdrop);
    layer.appendChild(frame);
    Object.assign(frame.style, px(to));
    document.body.appendChild(layer);

    var animations = [
      frame.animate([px(from), px(to)], { duration: FLIGHT_MS, easing: SPRING, fill: 'both' }),
      backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'both' }),
    ];

    // The photo has left its tile: show the tile's colour where it was.
    img.style.visibility = 'hidden';
    layer.addEventListener('click', cancelFromBackdrop);
    launch = { layer: layer, frame: frame, img: img, animations: animations };
    return true;
  }

  function endLaunch() {
    if (!launch) return;
    launch.layer.remove();
    launch.img.style.visibility = '';
    launch = null;
  }

  function clear() {
    root.removeAttribute('data-navigating');
    if (loadingLink) loadingLink.removeAttribute('data-loading');
    loadingLink = null;
    pending = null;
    clearTimeout(timer);
    endLaunch();
  }

  // Escape, or a click on the backdrop once the photo has landed: stay here.
  // (Clicks during the flight are ignored: the second click of a double-click
  // would otherwise cancel the photo it just opened.)
  function cancelFromBackdrop() {
    if (launch && launch.animations[0].playState === 'finished') cancel();
  }

  function cancel() {
    try {
      window.stop();
    } catch (error) {
      // Nothing to stop.
    }
    clear();
  }

  function start(link) {
    clear();
    root.setAttribute('data-navigating', '');
    if (link) {
      pending = { href: link.href };
      var isPhoto = link.matches(PHOTO_LINK) && !link.classList.contains('photo-nav');
      if (!(isPhoto && startLaunch(link)) && link.matches('.gallery-link, .search-result, .photo-nav')) {
        link.setAttribute('data-loading', '');
        loadingLink = link;
      }
    }
    // A navigation that never replaces the page (stopped, or a download)
    // shouldn't leave anything behind.
    timer = setTimeout(clear, 15000);
  }

  window.galleryNavigating = start;

  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var link = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (!link || link.hasAttribute('download')) return;
    if (link.target && link.target !== '_self') return;
    var url = new URL(link.href, location.href);
    if (url.origin !== location.origin) return;
    // Same page (a #year jump, say): nothing to wait for.
    if (url.pathname === location.pathname && url.search === location.search) return;
    start(link);
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && launch) cancel();
  });

  // Leaving: name what should travel, and tell the next page what to pair it with.
  window.addEventListener('pageswap', function (event) {
    var transition = event.viewTransition;
    var target = null;
    try {
      if (event.activation && event.activation.entry && event.activation.entry.url) {
        target = new URL(event.activation.entry.url);
      }
    } catch (error) {
      target = null;
    }
    if (!target && pending) target = new URL(pending.href, location.href);

    var toSlug = target && target.origin === location.origin ? photoSlugFromPath(target.pathname) : null;
    var here = heroSlug();
    var state = null;
    var element = null;

    if (toSlug && toSlug !== here) {
      // Previous/next between photo pages just crossfades.
      var step = document.querySelector('.photo-nav[data-photo-slug="' + CSS.escape(toSlug) + '"]');
      if (!step) {
        element = launch ? launch.frame : findTile(toSlug);
        if (element) state = { kind: 'open', slug: toSlug };
      }
    } else if (here && !toSlug) {
      element = hero();
      state = { kind: 'close', slug: here };
    }

    if (transition) {
      clearNames();
      if (element) {
        // The loading cues aren't part of the photo.
        if (loadingLink) loadingLink.removeAttribute('data-loading');
        setName(element);
      }
    }
    // Only a page that is about to animate in reads this.
    if (state && transition) state.at = Date.now();
    writeState(transition ? state : null);
  });

  function restoreScroll() {
    var y = null;
    try {
      var pendingScroll = JSON.parse(sessionStorage.getItem('gallery:pending-scroll') || 'null');
      var here = location.pathname + location.search + location.hash;
      if (pendingScroll && pendingScroll.url === here) y = pendingScroll.scrollY;
      var entry = performance.getEntriesByType('navigation')[0];
      var saved = history.state;
      if (y === null && entry && entry.type === 'back_forward' && saved && saved.galleryUrl === here) {
        y = saved.galleryScrollY;
      }
    } catch (error) {
      y = null;
    }
    if (typeof y === 'number' && Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
  }

  // Arriving: name the counterpart, or nothing (then the pages just crossfade).
  window.addEventListener('pagereveal', function (event) {
    var state = readState();
    writeState(null);
    // A page restored from the back/forward cache comes back as it was left.
    clearNames();
    clear();

    var transition = event.viewTransition;
    if (!transition || !state || Date.now() - state.at > 10000) return;

    var here = heroSlug();
    var element = null;
    var type = null;
    if (state.kind === 'open' && state.slug === here) {
      element = hero();
      type = 'to-photo';
    } else if (state.kind === 'close' && !here) {
      restoreScroll();
      element = findTile(state.slug);
      type = 'to-gallery';
      var img = element && element.querySelector('img');
      if (img) {
        img.loading = 'eager';
        img.fetchPriority = 'high';
      }
    }

    if (element) setName(element);
    if (type && transition.types) transition.types.add(type);
    transition.finished.then(clearNames, clearNames);
  });

  window.addEventListener('pageshow', function (event) {
    if (event.persisted) clear();
  });

  // Coming back to a gallery after a photo and the page isn't in the back/forward
  // cache: hold the first frame until the gallery has been parsed, so the tile is
  // there to land on.
  var incoming = readState();
  if (incoming && incoming.kind === 'close' && Date.now() - incoming.at < 10000 &&
      !photoSlugFromPath(location.pathname)) {
    var expect = document.createElement('link');
    expect.rel = 'expect';
    expect.href = '#page-end';
    expect.setAttribute('blocking', 'render');
    document.head.appendChild(expect);
  }
})();
