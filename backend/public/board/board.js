(function () {
  const parts = window.location.pathname.split('/').filter(Boolean);
  const token = parts[parts.length - 1];

  const toastEl = document.getElementById('toast');
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    setTimeout(() => { toastEl.style.display = 'none'; }, 5000);
  }

  function formatNgn(val) {
    return '₦' + Number(val || 0).toLocaleString();
  }

  function renderColumn(elId, items, actionType) {
    const container = document.getElementById(elId);
    if (!items || items.length === 0) {
      container.innerHTML = '<div class="empty">No orders here right now.</div>';
      return;
    }

    container.innerHTML = '';
    items.forEach((o) => {
      const card = document.createElement('div');
      card.className = 'order';

      const top = document.createElement('div');
      top.className = 'order-top';
      top.innerHTML = `<span class="tag">${o.orderTag}</span><span class="amt">${formatNgn(o.itemAmount)}</span>`;

      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = `${o.itemTitle} • Buyer: ${o.buyerPhone}`;

      card.appendChild(top);
      card.appendChild(meta);

      if (actionType === 'dispatch') {
        const btn = document.createElement('button');
        btn.className = 'btn green';
        btn.textContent = 'Mark Dispatched & Get Rider Code';
        btn.onclick = async () => {
          btn.disabled = true;
          btn.textContent = 'Updating...';
          try {
            const res = await fetch(`/api/v1/vendor/board/${encodeURIComponent(token)}/orders/${encodeURIComponent(o.reference)}/dispatch`, { method: 'POST' });
            const json = await res.json();
            if (json.status === 'OK') {
              showToast(`${o.orderTag} Dispatched! Rider Code: ${json.data.riderDeliveryCode}`);
              await loadBoard();
            } else {
              showToast(json.message || 'Failed to update order');
              btn.disabled = false;
              btn.textContent = 'Mark Dispatched & Get Rider Code';
            }
          } catch {
            showToast('Network error updating order');
            btn.disabled = false;
          }
        };
        card.appendChild(btn);
      } else if (actionType === 'arrived') {
        const btn = document.createElement('button');
        btn.className = 'btn';
        btn.textContent = o.riderArrivedAt ? 'Rider Arrival Logged ✓' : 'Log Rider Arrived';
        btn.disabled = Boolean(o.riderArrivedAt);
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            const res = await fetch(`/api/v1/vendor/board/${encodeURIComponent(token)}/orders/${encodeURIComponent(o.reference)}/arrived`, { method: 'POST' });
            const json = await res.json();
            if (json.status === 'OK') {
              showToast(`Rider arrival logged for ${o.orderTag}`);
              await loadBoard();
            }
          } catch {
            btn.disabled = false;
          }
        };
        card.appendChild(btn);
      }

      container.appendChild(card);
    });
  }

  async function loadBoard() {
    try {
      const res = await fetch(`/api/v1/vendor/board/${encodeURIComponent(token)}`);
      const json = await res.json();
      if (json.status !== 'OK') {
        document.getElementById('vendorTitle').textContent = 'Invalid Order Board Link';
        return;
      }

      const { vendor, columns } = json.data;
      document.getElementById('vendorTitle').textContent = `${vendor.businessName || vendor.vendorCode} (@${vendor.username})`;
      document.getElementById('vendorSub').textContent = `Trust Score: ${vendor.trustScore}% • Auto-refreshing every 5s`;

      document.getElementById('countPaid').textContent = `${columns.paidReadyToPack.length} Paid`;
      document.getElementById('countDisp').textContent = `${columns.dispatched.length} Dispatched`;
      document.getElementById('countDone').textContent = `${columns.settled.length} Settled`;

      renderColumn('colPaid', columns.paidReadyToPack, 'dispatch');
      renderColumn('colDisp', columns.dispatched, 'arrived');
      renderColumn('colDone', columns.settled, 'none');
    } catch {
      // silent retry on next poll
    }
  }

  loadBoard();
  setInterval(loadBoard, 5000);
})();
