(function () {
  var REPO = 'herdodp/snapgent-connector';
  var API = 'https://api.github.com/repos/' + REPO;

  function getJson(url) {
    return fetch(url, { headers: { Accept: 'application/vnd.github+json' } }).then(function (res) {
      if (!res.ok) throw new Error('GitHub API ' + res.status);
      return res.json();
    });
  }

  function setText(id, text) {
    var el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function loadReleases() {
    return getJson(API + '/releases?per_page=100').then(function (releases) {
      if (!Array.isArray(releases)) return;
      var total = 0;
      releases.forEach(function (release) {
        (release.assets || []).forEach(function (asset) {
          total += Number(asset.download_count) || 0;
        });
      });
      if (total > 0) setText('stat-downloads', total.toLocaleString('en-US'));
      var latest = releases.find(function (r) {
        return !r.draft && !r.prerelease && /^V/i.test(r.tag_name || '');
      });
      if (latest) setText('stat-release', latest.tag_name);
    });
  }

  function loadContributors() {
    return getJson(API + '/contributors?per_page=100').then(function (people) {
      if (!Array.isArray(people) || !people.length) return;
      var users = people.filter(function (p) { return p.type === 'User'; });
      var list = document.getElementById('contributor-list');
      if (!users.length || !list) return;
      setText('stat-contributors', String(users.length));
      list.textContent = '';
      users.forEach(function (p) {
        var li = document.createElement('li');
        var a = document.createElement('a');
        a.href = p.html_url;
        a.target = '_blank';
        a.rel = 'noopener';
        var img = document.createElement('img');
        img.src = p.avatar_url + (p.avatar_url.indexOf('?') > -1 ? '&' : '?') + 's=112';
        img.alt = '';
        img.width = 56;
        img.height = 56;
        img.loading = 'lazy';
        var span = document.createElement('span');
        var name = document.createElement('b');
        name.textContent = p.login;
        var small = document.createElement('small');
        small.textContent = p.contributions + (p.contributions === 1 ? ' contribution' : ' contributions');
        span.appendChild(name);
        span.appendChild(small);
        a.appendChild(img);
        a.appendChild(span);
        li.appendChild(a);
        list.appendChild(li);
      });
    });
  }

  // Static numbers in the HTML stay as the fallback if the API fails or is rate limited.
  loadReleases().catch(function () {});
  loadContributors().catch(function () {});
})();
