/*!
 * motion-kit 1.1 — готовые эффекты GSAP 3.15 на data-атрибутах, плавный скролл на Lenis.
 * Подключать после gsap.min.js, нужных плагинов и lenis.min.js (порядок — в SKILL.md навыка gsap).
 * Каждый эффект включается, только если на странице есть его атрибут, и молча
 * пропускается, если нужный плагин не подключён.
 */
(function () {
  "use strict";

  var root = document.documentElement;

  // Без GSAP показываем контент как есть — сайт не должен ломаться из-за анимаций
  if (!window.gsap) {
    root.classList.remove("js");
    console.warn("[motion-kit] GSAP не загружен — анимации отключены.");
    return;
  }

  const config = Object.assign({
    ease: "kit",                  // "kit" = своя кривая easeCurve, либо любое имя ease из GSAP
    easeCurve: "0.22,1,0.36,1",   // cubic-bezier для CustomEase
    duration: 1,
    stagger: 0.08,
    start: "top 85%",             // когда запускать появление элементов
    lenis: {},                    // настройки Lenis поверх наших (lerp, wheelMultiplier…); false — без плавного скролла
    smooth: 1.1,                  // инерция ScrollSmoother (секунды) — только если Lenis не подключён
    smoothTouch: 0.1,             // то же, на тач-экранах
    desktop: "(min-width: 768px)",
    headerOffset: null,           // отступ для якорей; по умолчанию высота [data-header]
    locale: null                  // формат чисел в счётчиках; по умолчанию lang страницы
  }, window.motionKitConfig || {});

  // Регистрируем только те плагины, что реально подключены
  const PLUGIN_NAMES = ["ScrollTrigger", "ScrollSmoother", "ScrollToPlugin", "SplitText", "ScrambleTextPlugin",
    "TextPlugin", "DrawSVGPlugin", "MorphSVGPlugin", "MotionPathPlugin", "Flip", "Draggable", "InertiaPlugin",
    "Observer", "CustomEase"];
  const has = {};
  PLUGIN_NAMES.forEach((name) => {
    if (window[name]) {
      gsap.registerPlugin(window[name]);
      has[name] = true;
    }
  });

  let ease = config.ease;
  if (ease === "kit") {
    if (has.CustomEase) {
      CustomEase.create("kit", config.easeCurve);
    } else {
      ease = "expo.out";
    }
  }
  gsap.defaults({ ease, duration: config.duration });

  const $$ = (selector, scope) => Array.from((scope || document).querySelectorAll(selector));
  const num = (value, fallback) => (value === undefined || value === null || value === "" || isNaN(+value) ? fallback : +value);
  const reduceQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const CYRILLIC = "АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЩЭЮЯ";
  const HIDDEN = "[data-anim], [data-split]:not([data-split='fill']), [data-reveal-img], [data-intro]";

  const kit = window.MotionKit = {
    config, ease, has,
    lenis: null,
    smoother: null,
    intro: null,
    refresh: () => has.ScrollTrigger && ScrollTrigger.refresh()
  };

  function headerOffset() {
    const header = document.querySelector("[data-header]");
    return config.headerOffset !== null ? config.headerOffset : (header ? header.offsetHeight : 0);
  }

  // Прокрутка к элементу, селектору или числу с учётом шапки — через Lenis, ScrollSmoother или нативно
  kit.scrollTo = (target, immediate) => {
    const offset = headerOffset();
    if (kit.lenis) {
      // Lenis сам учитывает scroll-padding-top — тогда второй отступ не нужен
      const padded = parseFloat(getComputedStyle(root).scrollPaddingTop) > 0;
      kit.lenis.scrollTo(target, { offset: padded ? 0 : -offset, immediate: !!immediate });
    } else if (kit.smoother) {
      kit.smoother.scrollTo(target, !immediate, "top " + offset + "px");
    } else if (has.ScrollToPlugin && !immediate) {
      gsap.to(window, { scrollTo: { y: target, offsetY: offset, autoKill: true }, duration: 1, ease: "power3.inOut" });
    } else {
      const el = typeof target === "string" ? document.querySelector(target) : target;
      const y = typeof el === "number" ? el : el ? el.getBoundingClientRect().top + window.scrollY - offset : null;
      if (y !== null) window.scrollTo({ top: y, behavior: immediate ? "auto" : "smooth" });
    }
  };

  function fontsReady() {
    const ready = document.fonts ? document.fonts.ready : Promise.resolve();
    return Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 1500))]);
  }

  /* ---------- Пресеты появления (data-anim) ---------- */

  const PRESETS = {
    "fade-up": { y: 60 },
    "fade-down": { y: -60 },
    "fade-left": { x: 80 },
    "fade-right": { x: -80 },
    "fade": {},
    "scale": { scale: 0.85 },
    "zoom-out": { scale: 1.15 },
    "blur": { y: 30, filter: "blur(14px)" },
    "rotate": { y: 80, rotation: 6, transformOrigin: "0% 100%" }
  };

  function animFrom(el) {
    return Object.assign({ autoAlpha: 0 }, PRESETS[el.dataset.anim] || PRESETS["fade-up"]);
  }

  function animTo(el) {
    const from = animFrom(el);
    const to = {
      autoAlpha: 1,
      duration: num(el.dataset.duration, config.duration),
      delay: num(el.dataset.delay, 0),
      ease
    };
    if ("x" in from) to.x = 0;
    if ("y" in from) to.y = 0;
    if ("rotation" in from) to.rotation = 0;
    if ("scale" in from) to.scale = 1;
    if ("filter" in from) {
      to.filter = "blur(0px)";
      to.clearProps = "filter";
    }
    return to;
  }

  /* ---------- Разбивка текста (data-split) ---------- */

  const SPLIT_STAGGER = { lines: 0.1, words: 0.045, chars: 0.018 };

  function splitKind(el) {
    const kind = el.dataset.split;
    return kind === "chars" || kind === "words" || kind === "fill" ? kind : "lines";
  }

  function splitVars(el) {
    const kind = splitKind(el);
    const vars = {
      type: kind === "chars" ? "lines,words,chars" : kind === "lines" ? "lines" : kind === "fill" ? "words" : "lines,words",
      aria: "auto"
    };
    if (kind !== "fill") vars.mask = "lines";
    return vars;
  }

  function splitTween(el, split, scrollTrigger) {
    const kind = splitKind(el);
    gsap.set(el, { autoAlpha: 1 });
    const vars = {
      yPercent: 115,
      duration: num(el.dataset.duration, 1.1),
      stagger: SPLIT_STAGGER[kind],
      ease,
      // после появления возвращаем исходную разметку — тогда текст правильно переносится при ресайзе
      onComplete: () => requestAnimationFrame(() => split.revert())
    };
    if (scrollTrigger) vars.scrollTrigger = scrollTrigger;
    return gsap.from(split[kind], vars);
  }

  function splitOnScroll(el) {
    SplitText.create(el, Object.assign(splitVars(el), {
      autoSplit: true,
      onSplit(self) {
        if (splitKind(el) === "fill") {
          return gsap.fromTo(self.words, { opacity: 0.18 }, {
            opacity: 1, ease: "none", stagger: 0.1,
            scrollTrigger: { trigger: el, start: "top 80%", end: "bottom 45%", scrub: true }
          });
        }
        return splitTween(el, self, { trigger: el, start: config.start, once: true });
      }
    }));
  }

  /* ---------- Раскрытие картинок (data-reveal-img) ---------- */

  const CLIP_FROM = {
    up: "inset(100% 0% 0% 0%)",
    down: "inset(0% 0% 100% 0%)",
    left: "inset(0% 0% 0% 100%)",
    right: "inset(0% 100% 0% 0%)"
  };

  function revealImage(el, scrollTrigger) {
    const media = el.querySelector("img, video, picture, canvas");
    const timeline = gsap.timeline(scrollTrigger ? { scrollTrigger } : {});
    timeline.fromTo(el,
      { autoAlpha: 1, clipPath: CLIP_FROM[el.dataset.revealImg] || CLIP_FROM.up },
      { clipPath: "inset(0% 0% 0% 0%)", duration: 1.3, ease: "power4.inOut" });
    if (media) timeline.fromTo(media, { scale: 1.35 }, { scale: 1, duration: 1.6, ease }, 0);
    return timeline;
  }

  /* ---------- Прелоадер и вступление (data-preloader, data-intro) ---------- */

  function introAnimation(el) {
    if (el.hasAttribute("data-split") && has.SplitText && splitKind(el) !== "fill") {
      return splitTween(el, SplitText.create(el, splitVars(el)), null);
    }
    if (el.hasAttribute("data-reveal-img")) return revealImage(el, null);
    const to = animTo(el);
    delete to.delay;
    return gsap.fromTo(el, animFrom(el), to);
  }

  function runIntro() {
    const preloader = document.querySelector("[data-preloader]");
    const items = $$("[data-intro]");
    let resolveIntro;
    kit.intro = new Promise((resolve) => (resolveIntro = resolve));

    const unlock = () => {
      root.classList.remove("is-loading");
      if (kit.lenis) kit.lenis.start();
      if (preloader) preloader.style.display = "none";
      if (has.ScrollTrigger) ScrollTrigger.refresh();
    };
    const finish = () => {
      document.dispatchEvent(new CustomEvent("motionkit:intro"));
      resolveIntro();
    };

    if (reduceQuery.matches || (!preloader && !items.length)) {
      if (items.length) gsap.set(items, { autoAlpha: 1 }); // пустой список — GSAP пишет предупреждение «target not found»
      unlock();
      finish();
      return;
    }

    if (preloader) root.classList.add("is-loading");

    fontsReady().then(() => {
      const timeline = gsap.timeline({ onComplete: finish });
      if (preloader) {
        const counter = preloader.querySelector("[data-preloader-count]");
        if (counter) {
          const state = { value: 0 };
          timeline.to(state, {
            value: 100, duration: 1.4, ease: "power2.inOut",
            onUpdate: () => (counter.textContent = Math.round(state.value))
          });
        }
        timeline.to(preloader, { yPercent: -100, duration: 1, ease: "power4.inOut" }, counter ? ">" : 0.3);
        timeline.call(unlock);
      }
      items.forEach((el, index) => {
        const position = index === 0 ? (preloader ? "-=0.45" : 0) : "<" + num(el.dataset.introGap, 0.15);
        timeline.add(introAnimation(el), position);
      });
    });
  }

  /* ---------- Счётчики (data-counter) ---------- */

  function counter(el, cleanups) {
    const original = el.textContent;
    const source = el.dataset.counter || original;
    const match = source.match(/-?\d[\d\s  .,]*/);
    if (!match) return;
    const numberText = match[0].trim().replace(/[\s  ]/g, "").replace(",", ".");
    const end = parseFloat(numberText);
    const decimals = (numberText.split(".")[1] || "").length;
    const fromData = !!el.dataset.counter;
    const prefix = fromData ? (el.dataset.prefix || "") : original.slice(0, original.indexOf(match[0]));
    const suffix = fromData ? (el.dataset.suffix || "") : original.slice(original.indexOf(match[0]) + match[0].trimEnd().length);
    const locale = config.locale || root.lang || "ru-RU";
    const format = (value) => value.toLocaleString(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    const state = { value: 0 };

    el.textContent = prefix + format(0) + suffix;
    gsap.to(state, {
      value: end,
      duration: num(el.dataset.duration, 2),
      ease: "power2.out",
      scrollTrigger: { trigger: el, start: config.start, once: true },
      onUpdate: () => (el.textContent = prefix + format(state.value) + suffix)
    });
    cleanups.push(() => (el.textContent = original));
  }

  /* ---------- Бегущая строка (data-marquee) ---------- */

  function marquee(el, cleanups) {
    const track = el.firstElementChild;
    if (!track) return null;
    const added = [];
    const originals = Array.from(track.children);
    let guard = 0;
    // дублируем содержимое, пока дорожка не станет шире контейнера — иначе будет пустой разрыв
    while (originals.length && track.scrollWidth < el.clientWidth && guard++ < 20) {
      originals.forEach((child) => {
        const copy = child.cloneNode(true);
        copy.setAttribute("aria-hidden", "true");
        track.appendChild(copy);
        added.push(copy);
      });
    }
    const clone = track.cloneNode(true);
    clone.setAttribute("aria-hidden", "true");
    el.appendChild(clone);
    added.push(clone);

    const speed = num(el.dataset.marqueeSpeed, 60);
    const reverse = el.hasAttribute("data-marquee-reverse");
    const tween = gsap.fromTo([track, clone],
      { xPercent: reverse ? -100 : 0 },
      {
        xPercent: reverse ? 0 : -100,
        ease: "none",
        repeat: -1,
        duration: track.offsetWidth / speed,
        // бесконечная анимация, которую можно крутить и назад (при скролле вверх)
        onReverseComplete() {
          this.totalTime(this.rawTime() + this.duration() * 100);
        }
      });
    cleanups.push(() => added.forEach((node) => node.remove()));
    return el.hasAttribute("data-marquee-static") ? null : tween;
  }

  function marqueeScrollBoost(tweens) {
    if (!tweens.length) return;
    ScrollTrigger.create({
      onUpdate(self) {
        const direction = self.direction < 0 ? -1 : 1;
        const boost = gsap.utils.clamp(1, 6, 1 + Math.abs(self.getVelocity()) / 500) * direction;
        tweens.forEach((tween) => {
          gsap.to(tween, {
            timeScale: boost, duration: 0.25, overwrite: true,
            onComplete: () => gsap.to(tween, { timeScale: direction, duration: 1.2, ease: "power2.out", overwrite: true })
          });
        });
      }
    });
  }

  /* ---------- Взаимодействие мышью (data-magnetic, data-tilt, data-cursor) ---------- */

  function listen(target, type, handler, cleanups, options) {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  }

  function magnetic(el, cleanups) {
    const strength = num(el.dataset.magnetic, 0.35);
    const xTo = gsap.quickTo(el, "x", { duration: 0.6, ease: "power3.out" });
    const yTo = gsap.quickTo(el, "y", { duration: 0.6, ease: "power3.out" });
    listen(el, "pointermove", (event) => {
      const rect = el.getBoundingClientRect();
      xTo((event.clientX - rect.left - rect.width / 2) * strength);
      yTo((event.clientY - rect.top - rect.height / 2) * strength);
    }, cleanups);
    listen(el, "pointerleave", () => {
      xTo(0);
      yTo(0);
    }, cleanups);
  }

  function tilt(el, cleanups) {
    const max = num(el.dataset.tilt, 8);
    gsap.set(el, { transformPerspective: 900 });
    const rotateX = gsap.quickTo(el, "rotationX", { duration: 0.5, ease: "power3.out" });
    const rotateY = gsap.quickTo(el, "rotationY", { duration: 0.5, ease: "power3.out" });
    listen(el, "pointermove", (event) => {
      const rect = el.getBoundingClientRect();
      rotateY(((event.clientX - rect.left) / rect.width - 0.5) * max * 2);
      rotateX(-((event.clientY - rect.top) / rect.height - 0.5) * max * 2);
    }, cleanups);
    listen(el, "pointerleave", () => {
      rotateX(0);
      rotateY(0);
    }, cleanups);
  }

  function cursor(el, cleanups) {
    root.classList.add("has-cursor");
    gsap.set(el, { xPercent: -50, yPercent: -50, x: window.innerWidth / 2, y: window.innerHeight / 2 });
    const xTo = gsap.quickTo(el, "x", { duration: 0.35, ease: "power3" });
    const yTo = gsap.quickTo(el, "y", { duration: 0.35, ease: "power3" });
    listen(window, "pointermove", (event) => {
      xTo(event.clientX);
      yTo(event.clientY);
    }, cleanups);
    listen(document, "pointerover", (event) => {
      const hovered = event.target.closest("a, button, label, input, textarea, select, [data-cursor-hover]");
      el.classList.toggle("is-hover", !!hovered);
    }, cleanups);
    cleanups.push(() => root.classList.remove("has-cursor"));
  }

  /* ---------- Сцены со скроллом ---------- */

  function parallax(el) {
    const amount = num(el.dataset.parallax, 15);
    gsap.fromTo(el, { yPercent: -amount }, {
      yPercent: amount,
      ease: "none",
      scrollTrigger: { trigger: el.parentElement || el, start: "top bottom", end: "bottom top", scrub: true }
    });
  }

  function pinHorizontal(section) {
    const track = section.querySelector("[data-pin-track]");
    if (!track) return;
    const distance = () => Math.max(0, track.scrollWidth - section.clientWidth);
    const tween = gsap.to(track, {
      x: () => -distance(),
      ease: "none",
      scrollTrigger: {
        trigger: section,
        start: "top top",
        end: () => "+=" + distance(),
        pin: true,
        scrub: 1,
        invalidateOnRefresh: true,
        anticipatePin: 1
      }
    });
    // элементы внутри дорожки появляются по мере горизонтального движения
    $$("[data-hscroll]", track).forEach((item) => {
      gsap.from(item, {
        autoAlpha: 0, y: 80, rotation: 3, duration: 0.9, ease,
        scrollTrigger: { trigger: item, containerAnimation: tween, start: "left 85%", toggleActions: "play none none reverse" }
      });
    });
  }

  function stackCards(container) {
    const cards = $$("[data-stack-card]", container);
    if (cards.length < 2) return;
    const top = num(container.dataset.stack, 80);
    const step = num(container.dataset.stackStep, 14);
    const last = cards[cards.length - 1];
    cards.forEach((card, index) => {
      gsap.set(card, { zIndex: index + 1, position: "relative" });
      if (card === last) return;
      const inner = card.firstElementChild || card;
      ScrollTrigger.create({
        trigger: card,
        start: "top " + (top + index * step) + "px",
        endTrigger: last,
        end: "top " + (top + (cards.length - 1) * step) + "px",
        pin: true,
        pinSpacing: false
      });
      // Явная стартовая точка: из computed «none» GSAP начинает с brightness(0), и карточка чернеет
      gsap.fromTo(inner, { scale: 1, filter: "brightness(1)" }, {
        scale: 0.92,
        filter: "brightness(0.7)",
        transformOrigin: "50% 0%",
        ease: "none",
        scrollTrigger: {
          trigger: cards[index + 1],
          start: "top bottom",
          end: "top " + (top + (index + 1) * step) + "px",
          scrub: true
        }
      });
    });
  }

  function zoomScene(section) {
    const media = section.querySelector("[data-zoom-media]");
    const fading = $$("[data-zoom-fade]", section);
    const timeline = gsap.timeline({
      scrollTrigger: {
        trigger: section,
        start: "top top",
        end: "+=" + num(section.dataset.zoomLength, 100) + "%",
        pin: true,
        scrub: 1
      }
    });
    if (media) timeline.fromTo(media, { scale: 1 }, { scale: num(section.dataset.zoom, 2.2), ease: "none" }, 0);
    if (fading.length) timeline.to(fading, { autoAlpha: 0, y: -60, ease: "none", stagger: 0.05 }, 0);
  }

  function drawSvg(el) {
    const SHAPES = "path, line, polyline, polygon, circle, rect, ellipse";
    const shapes = el.matches(SHAPES) ? [el] : $$(SHAPES, el);
    if (!shapes.length) return;
    const scrub = el.dataset.draw === "scrub";
    gsap.fromTo(shapes, { drawSVG: "0%" }, {
      drawSVG: "100%",
      duration: num(el.dataset.duration, 1.8),
      ease: scrub ? "none" : "power2.inOut",
      stagger: scrub ? 0 : 0.1,
      scrollTrigger: scrub
        ? { trigger: el, start: "top 80%", end: "bottom 50%", scrub: true }
        : { trigger: el, start: config.start, once: true }
    });
  }

  function scramble(el, cleanups) {
    const text = el.textContent.trim();
    const chars = /[а-яё]/i.test(text) ? CYRILLIC : "upperCase";
    const mode = el.dataset.scramble || "hover";
    const run = () => gsap.to(el, {
      duration: Math.min(1.6, 0.4 + text.length * 0.03),
      scrambleText: { text, chars, speed: 0.5, revealDelay: 0.2 },
      ease: "none",
      overwrite: true
    });
    if (mode !== "hover") ScrollTrigger.create({ trigger: el, start: config.start, once: true, onEnter: run });
    if (mode !== "enter") listen(el.closest("a, button") || el, "pointerenter", run, cleanups);
    cleanups.push(() => (el.textContent = text));
  }

  function morphIcon(el, cleanups) {
    const shape = el.dataset.morph;
    const original = el.getAttribute("d");
    if (!shape || !original) return;
    const trigger = el.closest("a, button, [data-morph-trigger]") || el.ownerSVGElement || el;
    const to = (value) => gsap.to(el, { morphSVG: value, duration: 0.6, ease: "power3.inOut", overwrite: true });
    listen(trigger, "pointerenter", () => to(shape), cleanups);
    listen(trigger, "pointerleave", () => to(original), cleanups);
    listen(trigger, "focus", () => to(shape), cleanups);
    listen(trigger, "blur", () => to(original), cleanups);
  }

  function progressBar(el) {
    gsap.fromTo(el, { scaleX: 0 }, {
      scaleX: 1, ease: "none", transformOrigin: "0% 50%",
      scrollTrigger: { start: 0, end: "max", scrub: 0.3 }
    });
  }

  function backgroundColors(sections) {
    if (!sections.length) return;
    const target = document.querySelector("[data-bg-target]") || document.body;
    const styles = getComputedStyle(target);
    const initial = { backgroundColor: styles.backgroundColor, color: styles.color };
    const paint = (colors) => gsap.to(target, Object.assign({ duration: 0.6, ease: "power2.out", overwrite: true }, colors));
    sections.forEach((section) => {
      const colors = { backgroundColor: section.dataset.bg, color: section.dataset.color || initial.color };
      ScrollTrigger.create({
        trigger: section,
        start: "top 55%",
        end: "bottom 55%",
        onEnter: () => paint(colors),
        onEnterBack: () => paint(colors),
        onLeave: () => paint(initial),
        onLeaveBack: () => paint(initial)
      });
    });
  }

  function velocitySkew(elements) {
    if (!elements.length) return;
    const proxy = { skew: 0 };
    const setSkew = gsap.quickSetter(elements, "skewY", "deg");
    const clamp = gsap.utils.clamp(-8, 8);
    gsap.set(elements, { transformOrigin: "right center", force3D: true });
    ScrollTrigger.create({
      onUpdate(self) {
        const skew = clamp(self.getVelocity() / -300);
        if (Math.abs(skew) > Math.abs(proxy.skew)) {
          proxy.skew = skew;
          gsap.to(proxy, { skew: 0, duration: 0.8, ease: "power3", overwrite: true, onUpdate: () => setSkew(proxy.skew) });
        }
      }
    });
  }

  /* ---------- Плавный скролл Lenis ---------- */

  function createLenis(cleanups) {
    const lenis = new Lenis(Object.assign({
      lerp: 0.1,
      allowNestedScroll: true       // блоки с overflow: auto (модалки, таблицы) скроллятся сами, без data-lenis-prevent
    }, config.lenis, { autoRaf: false }));
    // Lenis крутится в тике GSAP: один цикл кадров, ScrollTrigger обновляется в том же кадре
    const raf = (time) => lenis.raf(time * 1000);
    lenis.on("scroll", ScrollTrigger.update);
    gsap.ticker.add(raf);
    gsap.ticker.lagSmoothing(0);
    if (root.classList.contains("is-loading")) lenis.stop();
    cleanups.push(() => {
      gsap.ticker.remove(raf);
      gsap.ticker.lagSmoothing(500, 33);
      lenis.destroy();
      kit.lenis = null;
    });
    return lenis;
  }

  // data-speed и data-lag при Lenis — у ScrollSmoother они встроены, здесь считаем сами
  function speedEffects(lenis, cleanups) {
    const items = [];
    $$("[data-speed], [data-lag]").forEach((el) => {
      const raw = (el.dataset.speed || "1").trim();
      // "auto": картинка выше рамки проезжает её целиком, триггер — рамка
      if (raw === "auto") {
        const frame = el.parentElement;
        gsap.fromTo(el, { y: () => frame.offsetHeight - el.offsetHeight }, {
          y: 0,
          ease: "none",
          scrollTrigger: { trigger: frame, start: "top bottom", end: "bottom top", scrub: true, invalidateOnRefresh: true }
        });
        return;
      }
      const speed = num(raw.replace(/^clamp\(|\)$/g, ""), 1);
      const lag = num(el.dataset.lag, 0);
      if (speed === 1 && !lag) return;
      items.push({ el, speed, lag, clamp: raw.startsWith("clamp("), base: 0, lagged: lenis.scroll, setY: gsap.quickSetter(el, "y", "px") });
    });
    if (!items.length) return;

    // база — скролл, при котором центр элемента в центре экрана: там сдвиг нулевой.
    // clamp(): у элементов первого экрана сдвига нет в самом верху страницы
    const measure = () => items.forEach((item) => {
      const rect = item.el.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      item.base = top + rect.height / 2 - window.innerHeight / 2;
      if (item.clamp) item.base = top < window.innerHeight ? 0 : Math.min(item.base, ScrollTrigger.maxScroll(window));
    });
    const reset = () => items.forEach((item) => item.setY(0));
    const update = (time, delta) => {
      const scroll = lenis.scroll;
      items.forEach((item) => {
        // lag: элемент догоняет скролл примерно за lag секунд
        item.lagged = item.lag ? item.lagged + (scroll - item.lagged) * (1 - Math.exp(-delta / 1000 / (item.lag / 3))) : scroll;
        item.setY((item.lagged - item.base) * (1 - item.speed) + (scroll - item.lagged));
      });
    };

    measure();
    // перед пересчётом ScrollTrigger снимаем сдвиги, чтобы замеры шли по исходной вёрстке
    ScrollTrigger.addEventListener("refreshInit", reset);
    ScrollTrigger.addEventListener("refresh", measure);
    gsap.ticker.add(update);
    cleanups.push(() => {
      ScrollTrigger.removeEventListener("refreshInit", reset);
      ScrollTrigger.removeEventListener("refresh", measure);
      gsap.ticker.remove(update);
      reset();
    });
  }

  /* ---------- Фильтр с Flip и перетаскиваемый слайдер ---------- */

  function flipFilter(scope, cleanups) {
    const items = $$("[data-flip-item]", scope);
    const buttons = $$("[data-flip-filter]", scope);
    buttons.forEach((button) => {
      listen(button, "click", () => {
        const filter = button.dataset.flipFilter;
        buttons.forEach((other) => other.setAttribute("aria-pressed", other === button ? "true" : "false"));
        const state = Flip.getState(items);
        items.forEach((item) => {
          const categories = (item.dataset.category || "").split(/\s+/);
          item.style.display = filter === "all" || categories.includes(filter) ? "" : "none";
        });
        Flip.from(state, {
          duration: 0.7,
          ease,
          scale: true,
          absolute: true,
          onEnter: (elements) => gsap.fromTo(elements, { autoAlpha: 0, scale: 0.8 }, { autoAlpha: 1, scale: 1, duration: 0.6 }),
          onLeave: (elements) => gsap.to(elements, { autoAlpha: 0, scale: 0.8, duration: 0.4 }),
          onComplete: () => ScrollTrigger.refresh()
        });
      }, cleanups);
    });
    cleanups.push(() => items.forEach((item) => (item.style.display = "")));
  }

  function dragSlider(el, cleanups) {
    const track = el.querySelector("[data-drag-track]") || el.firstElementChild;
    if (!track) return;
    const slides = Array.from(track.children);
    const minX = () => Math.min(0, el.clientWidth - track.scrollWidth);
    const points = () => slides.map((slide) => Math.max(minX(), -slide.offsetLeft));
    const draggable = Draggable.create(track, {
      type: "x",
      bounds: { minX: minX(), maxX: 0 },
      inertia: !!has.InertiaPlugin,
      edgeResistance: 0.85,
      zIndexBoost: false,
      snap: has.InertiaPlugin ? { x: (value) => gsap.utils.snap(points(), value) } : undefined,
      onPress: () => el.classList.add("is-dragging"),
      onRelease: () => el.classList.remove("is-dragging")
    })[0];

    // кнопки «назад/вперёд» — чтобы слайдером можно было пользоваться без мыши
    const go = (direction) => {
      const list = points();
      const current = gsap.getProperty(track, "x");
      const index = list.reduce((best, point, i) => (Math.abs(point - current) < Math.abs(list[best] - current) ? i : best), 0);
      const next = list[gsap.utils.clamp(0, list.length - 1, index + direction)];
      gsap.to(track, { x: next, duration: 0.7, ease, onUpdate: () => draggable.update() });
    };
    const scope = el.closest("[data-drag-scope]") || el.parentElement;
    $$("[data-drag-prev]", scope).forEach((button) => listen(button, "click", () => go(-1), cleanups));
    $$("[data-drag-next]", scope).forEach((button) => listen(button, "click", () => go(1), cleanups));

    const applyBounds = () => draggable.applyBounds({ minX: minX(), maxX: 0 });
    ScrollTrigger.addEventListener("refresh", applyBounds);
    cleanups.push(() => {
      ScrollTrigger.removeEventListener("refresh", applyBounds);
      draggable.kill();
      gsap.set(track, { clearProps: "transform" });
    });
  }

  /* ---------- Плавные якоря ---------- */

  function smoothAnchors() {
    document.addEventListener("click", (event) => {
      const link = event.target.closest('a[href^="#"]');
      if (!link || reduceQuery.matches) return;
      const id = link.getAttribute("href");
      if (id.length < 2) return;
      let target;
      try {
        target = document.querySelector(id);
      } catch (error) {
        return;
      }
      if (!target) return;
      event.preventDefault();
      kit.scrollTo(target);
      history.pushState(null, "", id);
      if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
    });
  }

  /* ---------- Пересчёт после загрузки картинок и шрифтов ---------- */

  function refreshOnAssets() {
    let timer;
    const queue = () => {
      clearTimeout(timer);
      timer = setTimeout(() => ScrollTrigger.refresh(), 200);
    };
    $$("img").forEach((img) => {
      if (!img.complete) img.addEventListener("load", queue, { once: true });
    });
    fontsReady().then(queue);
  }

  /* ---------- Запуск ---------- */

  function init() {
    runIntro();
    smoothAnchors();

    if (!has.ScrollTrigger) {
      gsap.set($$(HIDDEN).filter((el) => !el.hasAttribute("data-intro")), { autoAlpha: 1 });
      console.warn("[motion-kit] ScrollTrigger не подключён — эффекты при скролле отключены.");
      return;
    }

    ScrollTrigger.config({ ignoreMobileResize: true });
    refreshOnAssets();

    const media = gsap.matchMedia();
    media.add({
      // matchMedia запускает функцию, только если совпало хоть одно условие — "all" совпадает всегда
      always: "all",
      reduce: "(prefers-reduced-motion: reduce)",
      desktop: config.desktop,
      fine: "(hover: hover) and (pointer: fine)"
    }, (context) => {
      const { reduce, desktop, fine } = context.conditions;
      const cleanups = [];

      // «Уменьшить движение» в системе: всё видно сразу, без сцен и параллакса
      if (reduce) {
        gsap.set($$(HIDDEN).filter((el) => !el.hasAttribute("data-intro")), { autoAlpha: 1 });
        return;
      }

      // Плавный скролл создаётся первым — остальные ScrollTrigger подстраиваются под него.
      // Основной — Lenis (нативный скролл: sticky, fixed и поиск по странице работают);
      // ScrollSmoother — только для старых страниц с #smooth-wrapper и без Lenis
      if (window.Lenis && config.lenis !== false) {
        kit.lenis = createLenis(cleanups);
        speedEffects(kit.lenis, cleanups);
      } else if (has.ScrollSmoother && document.querySelector("#smooth-wrapper") && document.querySelector("#smooth-content")) {
        kit.smoother = ScrollSmoother.create({ smooth: config.smooth, smoothTouch: config.smoothTouch, effects: true });
      }
      if ((kit.lenis || kit.smoother) && location.hash) {
        try {
          const target = document.querySelector(location.hash);
          if (target) kit.scrollTo(target, true);
        } catch (error) { /* некорректный якорь в адресе — игнорируем */ }
      }

      // Сцены с закреплением
      if (desktop) $$("[data-pin-horizontal]").forEach(pinHorizontal);
      $$("[data-stack]").forEach(stackCards);
      $$("[data-zoom]").forEach(zoomScene);

      // Появление элементов
      const animated = $$("[data-anim]:not([data-intro])");
      animated.forEach((el) => gsap.set(el, animFrom(el)));
      if (animated.length) {
        ScrollTrigger.batch(animated, {
          start: config.start,
          once: true,
          onEnter: (batch) => batch.forEach((el, index) => {
            const to = animTo(el);
            to.delay += index * config.stagger;
            gsap.to(el, to);
          })
        });
      }
      if (has.SplitText) {
        $$("[data-split]:not([data-intro])").forEach(splitOnScroll);
      } else {
        gsap.set($$("[data-split]:not([data-intro])"), { autoAlpha: 1 });
      }
      $$("[data-reveal-img]:not([data-intro])").forEach((el) => revealImage(el, { trigger: el, start: config.start, once: true }));

      // Цифры, строки, параллакс, SVG
      $$("[data-counter]").forEach((el) => counter(el, cleanups));
      marqueeScrollBoost($$("[data-marquee]").map((el) => marquee(el, cleanups)).filter(Boolean));
      $$("[data-parallax]").forEach(parallax);
      if (has.DrawSVGPlugin) $$("[data-draw]").forEach(drawSvg);
      if (has.ScrambleTextPlugin) $$("[data-scramble]").forEach((el) => scramble(el, cleanups));
      $$("[data-progress]").forEach(progressBar);
      backgroundColors($$("[data-bg]"));
      velocitySkew($$("[data-skew]"));

      // Мышь — только там, где она есть
      if (fine) {
        $$("[data-magnetic]").forEach((el) => magnetic(el, cleanups));
        $$("[data-tilt]").forEach((el) => tilt(el, cleanups));
        const cursorEl = document.querySelector("[data-cursor]");
        if (cursorEl) cursor(cursorEl, cleanups);
        if (has.MorphSVGPlugin) $$("[data-morph]").forEach((el) => morphIcon(el, cleanups));
      }

      if (has.Flip) $$("[data-flip]").forEach((el) => flipFilter(el, cleanups));
      if (has.Draggable) $$("[data-drag-slider]").forEach((el) => dragSlider(el, cleanups));

      // ScrollTrigger пересчитывает позиции в порядке появления на странице
      ScrollTrigger.sort();
      if (document.readyState === "complete") ScrollTrigger.refresh();

      return () => {
        cleanups.forEach((cleanup) => cleanup());
        kit.smoother = null;
      };
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
