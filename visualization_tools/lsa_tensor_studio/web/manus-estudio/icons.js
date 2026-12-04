const shapes={
eye:'<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
anatomy:'<path d="m8.6 15.6 7-7m-9 5.1c-1.7-.7-3.8.5-3.8 2.2 0 1.4.8 2.2 1.9 2.5.3 1.3 1.2 2.2 2.4 2.2 1.8 0 3-1.9 2.4-3.7l7.4-7.4c1.6.7 3.8-.5 3.8-2.3 0-1.4-.8-2.2-2-2.5-.3-1.3-1.2-2-2.4-2-1.9 0-3 2-2.4 3.6l-7.3 7.4Z"/>',
rim:'<circle cx="12" cy="12" r="5.5"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2m-2.5-7.5-1.5 1.6m-12 12 1.5-1.6"/>',
help:'<circle cx="12" cy="12" r="9"/><path d="M9.3 9a2.8 2.8 0 0 1 5.4 1c0 2-2.7 2.2-2.7 4"/><path d="M12 17h.01"/>',
download:'<path d="M12 3v11m-4-4 4 4 4-4M4 16v4h16v-4"/>',
chevronDown:'<path d="m6 9 6 6 6-6"/>',layers:'<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
bones:'<circle cx="6" cy="18" r="2.3"/><circle cx="11" cy="10" r="2.1"/><circle cx="18" cy="5" r="2.4"/><path d="m7 16 3-4m3-3 3-2"/>',
mesh:'<path d="m12 2 9 6v9l-9 5-9-5V8l9-6Zm0 0 4 10-4 10-4-10 4-10ZM3 8l5 4h8l5-4M3 17l5-5m8 0 5 5"/>',
orbit:'<circle cx="12" cy="12" r="3"/><ellipse cx="12" cy="12" rx="10" ry="5" transform="rotate(-36 12 12)"/><path d="M7.4 5.1a8.1 8.1 0 0 1 9.7 13.1"/>',
hand:'<path d="M7 13V7a1.4 1.4 0 0 1 2.8 0v5-8a1.4 1.4 0 0 1 2.8 0v8-7a1.4 1.4 0 0 1 2.8 0v7-4a1.4 1.4 0 0 1 2.8 0v7c0 4-2.5 6.5-6 6.5-2.3 0-4.3-1.3-5.5-3.3l-3.2-5a1.6 1.6 0 0 1 2.6-1.9L8 15"/>',
zoomIn:'<circle cx="10" cy="10" r="6.5"/><path d="m15 15 5 5m-13-10h6m-3-3v6"/>',zoomOut:'<circle cx="10" cy="10" r="6.5"/><path d="m15 15 5 5m-13-10h6"/>',
flip:'<path d="M3.5 11a8.5 6 0 0 1 14.9-3.5l1.8 1.8M20.5 3.5v5h-5m5 4.5a8.5 6 0 0 1-14.9 3.5l-1.8-1.8M3.5 20.5v-5h5"/>',frame:'<path d="M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5"/>',reset:'<path d="M4 9a8 8 0 1 1 0 6m0-12v6h6"/>',
plus:'<path d="M12 5v14M5 12h14"/>',joints:'<circle cx="6" cy="6" r="2"/><circle cx="17" cy="11" r="2"/><circle cx="10" cy="19" r="2"/><path d="m8 7 7 3m.5 3-4.3 4.4"/>',
sun:'<circle cx="12" cy="12" r="3.4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.8 4.8l1.5 1.5m11.4 11.4 1.5 1.5M19.2 4.8l-1.5 1.5M6.3 17.7l-1.5 1.5"/>',
contrast:'<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17" fill="currentColor"/>',
mouse:'<rect x="5.5" y="2" width="13" height="20" rx="6.5"/><path d="M12 5v5"/>',x:'<path d="m6 6 12 12M18 6 6 18"/>',
cube:'<path d="m12 2 9 5v10l-9 5-9-5V7l9-5Zm0 10L3 7m9 5 9-5m-9 5v10"/>',image:'<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 18 5-5 3 3 4-6 5 7"/>',
file:'<path d="M5 2h9l5 5v15H5V2Zm8 0v6h6M8 13h8m-8 4h6"/>',code:'<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-16-2 20"/>'
};
export function drawIcons(scope=document){scope.querySelectorAll('i[data-icon]').forEach(el=>{el.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24">'+(shapes[el.dataset.icon]||'')+'</svg>'})}
