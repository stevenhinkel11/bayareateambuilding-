// Client photo gallery for /photos/<name>. Photos are not stored in this website:
// they come from a Cloudflare Worker that checks the password on every request.
(function () {
    const match = location.pathname.match(/^\/photos\/([A-Za-z0-9_-]+)\/?$/);
    if (!match) return;

    const API = ['localhost', '127.0.0.1'].includes(location.hostname)
        ? 'http://localhost:8790'
        : 'https://batb-gallery.stevenhinkel.workers.dev';
    const slug = match[1].toLowerCase();
    const key = 'gallery:' + slug;
    const $ = id => document.getElementById(id);
    const cache = new Map();
    let photos = [], current = 0, timer = null, touchX = 0;
    let token = '';
    try { token = sessionStorage.getItem(key) || ''; } catch (e) { /* private mode */ }

    function showSignin(message) {
        $('missing').hidden = true;
        $('gallery').hidden = true;
        $('signin').hidden = false;
        $('signin-message').textContent = message || '';
    }

    async function get(path) {
        const response = await fetch(API + '/' + path, { headers: { Authorization: 'Bearer ' + token } });
        if (response.status === 401) {
            if ($('viewer').open) $('viewer').close();
            showSignin('Please enter the password again.');
        }
        if (!response.ok) throw new Error('request failed');
        return response;
    }

    // Thumbnails and screen-sized views are fetched once, then reused.
    function imageUrl(path) {
        if (!cache.has(path)) {
            const url = get(path).then(r => r.blob()).then(URL.createObjectURL);
            url.catch(() => cache.delete(path));
            cache.set(path, url);
        }
        return cache.get(path);
    }

    function saveBlob(blob, name) {
        const url = URL.createObjectURL(blob);
        const link = Object.assign(document.createElement('a'), { href: url, download: name });
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }

    async function save(index) {
        const name = photos[index].name;
        try { saveBlob(await (await get('photos/' + name)).blob(), name); }
        catch (e) { alert('That download did not work. Please reload the page and try again.'); }
    }

    // ---- Enlarged view and slideshow ----
    async function show(index) {
        current = (index + photos.length) % photos.length;
        const wanted = current;
        $('count').textContent = (current + 1) + ' of ' + photos.length;
        $('large').alt = 'Event photo ' + (current + 1);
        const url = await imageUrl(photos[wanted].view);
        if (wanted === current) $('large').src = url;
    }
    function stop() {
        clearInterval(timer);
        timer = null;
        $('play').textContent = 'Play';
    }
    function start() {
        stop();
        timer = setInterval(() => show(current + 1), 4000);
        $('play').textContent = 'Pause';
    }
    function open(index) {
        $('large').removeAttribute('src');
        show(index);
        $('viewer').showModal();
    }
    function step(by) {
        stop();
        show(current + by);
    }

    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        observer.unobserve(entry.target);
        imageUrl(entry.target.dataset.thumb).then(url => { entry.target.src = url; });
    }), { rootMargin: '300px' });

    function card(photo, index) {
        const box = document.createElement('div');
        box.className = 'photo-card';
        const button = Object.assign(document.createElement('button'), { type: 'button', className: 'open' });
        const img = document.createElement('img');
        img.alt = 'Enlarge event photo ' + (index + 1);
        img.dataset.thumb = photo.thumb;
        button.appendChild(img);
        button.addEventListener('click', () => open(index));
        const download = Object.assign(document.createElement('button'), { type: 'button', className: 'save', textContent: 'Download' });
        download.addEventListener('click', () => save(index));
        box.append(button, download);
        observer.observe(img);
        return box;
    }

    async function load() {
        try {
            const manifest = await (await get('manifest.json')).json();
            if (manifest.slug !== slug) return showSignin();
            photos = manifest.photos;
            $('title').textContent = manifest.title;
            document.title = manifest.title + ' | Bay Area Team Building';
            $('grid').replaceChildren(...photos.map(card));
            $('missing').hidden = true;
            $('signin').hidden = true;
            $('gallery').hidden = false;
        } catch (e) {
            if ($('signin').hidden) showSignin('The photos could not be loaded. Please try again.');
        }
    }

    $('signin-form').addEventListener('submit', async event => {
        event.preventDefault();
        $('signin-message').textContent = '';
        try {
            const response = await fetch(API + '/login', {
                method: 'POST',
                body: new URLSearchParams({ event: slug, password: $('password').value })
            });
            if (response.status === 429) return showSignin('Too many tries. Wait a minute and try again.');
            if (response.status === 401) return showSignin('That password did not work.');
            if (!response.ok) throw new Error('sign in failed');
            token = (await response.json()).token;
            try { sessionStorage.setItem(key, token); } catch (e) { /* private mode */ }
            $('password').value = '';
            $('signin').hidden = true;
            await load();
        } catch (e) {
            showSignin('The photos are not available right now.');
        }
    });

    // ---- Download all: one zip, built in the browser (photos are stored as is) ----
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
        return n >>> 0;
    });
    function crc32(bytes) {
        let c = 0xffffffff;
        for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    }
    function record(size, fields) {
        const view = new DataView(new ArrayBuffer(size));
        let offset = 0;
        for (const [width, value] of fields) {
            view[width === 2 ? 'setUint16' : 'setUint32'](offset, value, true);
            offset += width;
        }
        return new Uint8Array(view.buffer);
    }

    $('all').addEventListener('click', () => $('size').showModal());
    $('size-cancel').addEventListener('click', () => $('size').close());
    document.querySelectorAll('#size [data-size]').forEach(choice => choice.addEventListener('click', () => {
        $('size').close();
        downloadAll(choice.dataset.size === 'small');
    }));

    // "Smaller" uses the screen-sized copies (up to 2000px) made for the slideshow.
    async function downloadAll(small) {
        const button = $('all');
        const label = button.textContent;
        const parts = [], directory = [];
        let offset = 0, directorySize = 0;
        button.disabled = true;
        try {
            for (const [index, photo] of photos.entries()) {
                button.textContent = 'Preparing ' + (index + 1) + ' of ' + photos.length + '...';
                const path = small ? photo.view : 'photos/' + photo.name;
                const data = new Uint8Array(await (await get(path)).arrayBuffer());
                const name = new TextEncoder().encode(path.split('/').pop());
                const common = [[2, 20], [2, 0], [2, 0], [2, 0], [2, 33], [4, crc32(data)], [4, data.length], [4, data.length], [2, name.length], [2, 0]];
                const local = record(30, [[4, 0x04034b50], ...common]);
                const central = record(46, [[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]);
                parts.push(local, name, data);
                directory.push(central, name);
                offset += local.length + name.length + data.length;
                directorySize += central.length + name.length;
            }
            const end = record(22, [[4, 0x06054b50], [2, 0], [2, 0], [2, photos.length], [2, photos.length], [4, directorySize], [4, offset], [2, 0]]);
            saveBlob(new Blob([...parts, ...directory, end], { type: 'application/zip' }), small ? 'event-photos-smaller.zip' : 'event-photos.zip');
            button.textContent = label;
        } catch (e) {
            button.textContent = 'Something went wrong. Reload and try again.';
        }
        button.disabled = false;
    }

    $('slideshow').addEventListener('click', () => { open(0); start(); });
    $('prev').addEventListener('click', () => step(-1));
    $('next').addEventListener('click', () => step(1));
    $('close').addEventListener('click', () => $('viewer').close());
    $('play').addEventListener('click', () => (timer ? stop() : start()));
    $('save').addEventListener('click', () => save(current));
    $('viewer').addEventListener('close', stop);
    $('viewer').addEventListener('keydown', event => {
        if (event.key === 'ArrowLeft') step(-1);
        if (event.key === 'ArrowRight') step(1);
    });
    $('viewer').addEventListener('touchstart', event => { touchX = event.touches[0].clientX; }, { passive: true });
    $('viewer').addEventListener('touchend', event => {
        const moved = event.changedTouches[0].clientX - touchX;
        if (Math.abs(moved) > 50) step(moved < 0 ? 1 : -1);
    });

    if (token) { $('missing').hidden = true; load(); } else { showSignin(); }
})();
