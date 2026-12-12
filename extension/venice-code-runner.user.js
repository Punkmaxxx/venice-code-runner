// ==UserScript==
// @name         Venice Code Runner
// @namespace    local.venice.runner
// @version      1.3.1
// @description  Run/Save/Copy + batch queue for Venice code blocks.
// @match        https://venice.ai/chat/*
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @run-at       document-end
// ==/UserScript==

console.log("VCR LOADED");

(function() {
    "use strict";

    var BASE = "http://127.0.0.1:8766";
    var PROJECT = "";
    var checked = {};
    var barIdCounter = 0;
    var chatAPI = JSON.parse(localStorage.getItem("vcr_chat_api") || "null");

    // Try to discover the chat API from network logs or known endpoints
    function discoverAPI() {
        // Check performance entries for chat API calls
        try {
            var entries = performance.getEntriesByType("resource") || [];
            for (var i = 0; i < entries.length; i++) {
                var url = entries[i].name;
                if (url.indexOf("inference/chat") !== -1 || url.indexOf("chat/completions") !== -1) {
                    return url;
                }
            }
        } catch(e) {}
        // Try common Venice inference endpoints
        var candidates = [
            "https://outerface.venice.ai/api/inference/chat/completions",
            "https://outerface.venice.ai/api/inference/chat",
            "https://venice.ai/api/inference/chat/completions"
        ];
        for (var c = 0; c < candidates.length; c++) {
            if (document.querySelector('link[href*="' + candidates[c] + '"], script[src*="' + candidates[c] + '"]')) {
                return candidates[c];
            }
        }
        return candidates[0]; // best guess
    }
    var DISCOVERED_URL = chatAPI ? chatAPI.url : discoverAPI();

    // Learn API by scanning performance entries after user sends a message
    function learnFromNetwork() {
        try {
            var entries = performance.getEntriesByType("resource") || [];
            for (var i = entries.length - 1; i >= 0; i--) {
                var url = entries[i].name;
                if (url.indexOf("inference/chat") !== -1 || url.indexOf("chat/completions") !== -1) {
                    DISCOVERED_URL = url;
                    // Try to get the request body from the initiator
                    var body = {model: "auto", messages: [{role: "user", content: "[LEARNED]"}], stream: true};
                    chatAPI = {url: url, method: "POST", body: body};
                    localStorage.setItem("vcr_chat_api", JSON.stringify(chatAPI));
                    console.log("VCR: learned API:", url);
                    showToast("API learned! Auto-send is now active");
                    return true;
                }
            }
        } catch(e) {}
        return false;
    }

    // Send a message via Venice's internal API using page-context fetch
    function sendViaAPI(text) {
        if (!DISCOVERED_URL) return false;
        // Get the actual model from the page if possible
        var model = "deepseek-4.1-flash-uncensored";
        var modelEl = document.querySelector("[class*=model-select], [class*=model-picker], [data-model]");
        if (modelEl) {
            var m = modelEl.getAttribute("data-model") || modelEl.textContent.trim();
            if (m) model = m;
        }
        // Try to get the conversation history from the page's indexedDB or state
        // For now, just send a simple message
        var body = {
            model: model,
            messages: [{role: "user", content: text}],
            stream: true
        };
        console.log("VCR: sending via API to", DISCOVERED_URL, "model:", model);
        fetch(DISCOVERED_URL, {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify(body),
            credentials: "include"
        }).then(async function(r) {
            if (r.ok) {
                console.log("VCR: API send OK, status:", r.status);
                // The streaming response won't appear in the UI automatically
                // But the API call confirms the endpoint works
            } else {
                var errText = await r.text().catch(function(){return "unknown"});
                console.log("VCR: API send failed", r.status, errText.slice(0,200));
                // Fall back to DOM paste
                pasteToDOM(text);
            }
        }).catch(function(e) {
            console.log("VCR: API error, falling back to paste:", e);
            pasteToDOM(text);
        });
        return true;
    }

    function showToast(msg) {
        var e=document.createElement("div");e.textContent=msg;
        e.style.cssText="position:fixed;bottom:60px;right:20px;z-index:999999;background:#1f2937;color:#e5e7eb;padding:8px 14px;border-radius:6px;font:12px sans-serif;box-shadow:0 4px 20px rgba(0,0,0,0.5);border:1px solid #2563eb";
        document.body.appendChild(e);
        setTimeout(function(){e.style.transition="opacity 0.3s";e.style.opacity="0";setTimeout(function(){e.remove()},300)},4000);
    }

    GM_xmlhttpRequest({
        method: "GET", url: BASE + "/project", timeout: 3000,
        onload: function(r) {
            try { var d = JSON.parse(r.responseText); if (d.current) PROJECT = d.current; } catch(e) {}
            addUI();
        },
        onerror: function() { addUI(); }
    });

    function addUI() {
        var badge = document.createElement("div");
        badge.id = "vcr-badge";
        badge.textContent = PROJECT ? "VCR: " + PROJECT.split("/").pop() : "VCR";
        badge.style.cssText = "position:fixed;left:10px;bottom:10px;z-index:999999;background:#154c32;color:#e5e7eb;padding:3px 8px;border-radius:5px;font:11px monospace;cursor:pointer;border:1px solid rgba(255,255,255,0.15)";
        document.body.appendChild(badge);
        // Badge click: first click = ready to learn, second click = scan + save
        var learnPending = false;
        badge.onclick = function() {
            if (learnPending) {
                if (learnFromNetwork()) {
                    showToast("API learned! Auto-send active");
                    badge.textContent = PROJECT ? "VCR: " + PROJECT.split("/").pop() : "VCR: API";
                } else {
                    showToast("No API call found. Send a message first, then click badge again");
                }
                learnPending = false;
            } else {
                learnPending = true;
                showToast("Send a message, then click badge again to learn API");
                setTimeout(function(){learnPending = false;}, 20000);
            }
        };

        var autoRun = false;
        var autoTimer = null;
        var autoStartBarId = 0;
        var autoProcessedBarId = 0;

        var runAll = document.createElement("div");
        runAll.id = "vcr-runall";
        runAll.textContent = "\u25B6\u25B6 Run 0";
        runAll.style.cssText = "position:fixed;left:10px;bottom:32px;z-index:999999;display:none;background:#059669;color:#fff;padding:3px 8px;border-radius:5px;font:11px monospace;cursor:pointer;border:1px solid rgba(255,255,255,0.15)";
        runAll.onclick = runChecked;
        document.body.appendChild(runAll);

        // Auto-run toggle
        var autoBtn = document.createElement("div");
        autoBtn.id = "vcr-auto";
        autoBtn.textContent = "\u27F3 Auto";
        autoBtn.style.cssText = "position:fixed;left:10px;bottom:54px;z-index:999999;background:#4b5563;color:#9ca3af;padding:3px 8px;border-radius:5px;font:11px monospace;cursor:pointer;border:1px solid rgba(255,255,255,0.15)";
        autoBtn.onclick = function() {
            autoRun = !autoRun;
            autoBtn.style.background = autoRun ? "#059669" : "#4b5563";
            autoBtn.style.color = autoRun ? "#fff" : "#9ca3af";
            autoBtn.textContent = autoRun ? "\u27F3 Auto: ON" : "\u27F3 Auto";
            showToast(autoRun ? "Auto-run ON (new blocks only)" : "Auto-run OFF");
            if (autoRun) {
                autoStartBarId = barIdCounter;
                autoProcessedBarId = barIdCounter;
                scheduleAutoRun();
            }
        };
        document.body.appendChild(autoBtn);
        console.log("VCR badge added");

        function isGenerating() {
            // Check for a "stop" button that appears during AI response generation
            var btns = document.querySelectorAll("button");
            for (var i = 0; i < btns.length; i++) {
                var text = (btns[i].textContent || "").toLowerCase();
                var aria = (btns[i].getAttribute("aria-label") || "").toLowerCase();
                if (text.indexOf("stop") !== -1 || aria.indexOf("stop") !== -1) {
                    if (btns[i].offsetWidth > 0) return true;
                }
            }
            return false;
        }

        function waitForResponseThenRun() {
            var checks = 0;
            var maxChecks = 300; // 5 minutes max wait
            var phase = "waitForStart"; // waitForStart → waitForEnd → done
            var checkInterval = setInterval(function() {
                checks++;
                if (checks > maxChecks) {
                    clearInterval(checkInterval);
                    return;
                }
                if (phase === "waitForStart") {
                    // First, wait for the stop button to appear (AI started generating)
                    if (isGenerating()) {
                        phase = "waitForEnd";
                        console.log("VCR: AI started generating");
                    }
                } else if (phase === "waitForEnd") {
                    // Then wait for it to disappear (AI finished)
                    if (!isGenerating()) {
                        clearInterval(checkInterval);
                        console.log("VCR: AI finished, scheduling next run");
                        setTimeout(scheduleAutoRun, 2000);
                    }
                }
            }, 1000);
        }

        function scheduleAutoRun() {
            if (!autoRun) return;
            clearTimeout(autoTimer);
            autoTimer = setTimeout(function() {
                if (!autoRun) return;
                // Only auto-check blocks that haven't been processed yet
                var bars = document.querySelectorAll(".vcr-bar input[type=checkbox]:not(:checked)");
                var newChecked = 0;
                var maxId = autoProcessedBarId;
                for (var i = 0; i < bars.length; i++) {
                    var bar = bars[i].closest(".vcr-bar");
                    if (bar && bar.dataset.barId) {
                        var id = parseInt(bar.dataset.barId.replace("b",""), 10);
                        if (id > autoProcessedBarId) {
                            bars[i].checked = true;
                            bars[i].dispatchEvent(new Event("change", {bubbles:true}));
                            newChecked++;
                            if (id > maxId) maxId = id;
                        }
                    }
                }
                // Trigger run if new blocks were checked
                if (newChecked > 0 && !isGenerating()) {
                    autoProcessedBarId = maxId;
                    runChecked();
                }
            }, 3000);
        }

        function processPre(pre) {
            if (pre.getAttribute("data-vcr")) return;
            pre.setAttribute("data-vcr", "1");
            var code = (pre.textContent || "").trim();
            if (code.length < 5) return;
            var lang = "sh";
            var m = (pre.className || "").match(/language-(\w+)/);
            if (m) lang = m[1];
            var codeEl = pre.querySelector("code");
            if (codeEl) { m = (codeEl.className || "").match(/language-(\w+)/); if (m) lang = m[1]; }
            var barId = "b" + (++barIdCounter);
            var bar = document.createElement("div");
            bar.className = "vcr-bar";
            bar.dataset.barId = barId;
            bar.style.cssText = "display:flex;gap:3px;padding:3px 8px;justify-content:flex-end;align-items:center;background:rgba(0,0,0,0.25);border-radius:0 0 5px 5px";
            var cb = document.createElement("input");
            cb.type = "checkbox";
            cb.style.cssText = "margin:0;cursor:pointer;accent-color:#16a34a;width:13px;height:13px";
            cb.onchange = function() { if (cb.checked) checked[barId] = {code:code, lang:lang}; else delete checked[barId]; updateRunAll(); };
            
            var runBtn = document.createElement("button");
            runBtn.textContent = "\u25B6";
            runBtn.style.cssText = "font:bold 11px sans-serif;padding:1px 6px;border:1px solid #16a34a;border-radius:4px;cursor:pointer;color:#fff;background:#16a34a;line-height:1.5";
            runBtn.onclick = function(e) {
                e.stopPropagation(); runBtn.textContent = "\u2026"; runBtn.disabled = true;
                GM_xmlhttpRequest({method:"POST", url:BASE+"/venice", headers:{"Content-Type":"application/json"}, data:JSON.stringify({code:code, lang:lang, action:"run", cwd:PROJECT}), timeout:120000,
                    onload:function(r){try{var d=JSON.parse(r.responseText);if(r.status===200){showOutput(d.stdout||"",d.stderr||"",d.exit_code);if(d.project){PROJECT=d.project;badge.textContent="VCR: "+d.project.split("/").pop()}}}catch(e){}runBtn.textContent="\u25B6";runBtn.disabled=false},
                    onerror:function(){runBtn.textContent="\u25B6";runBtn.disabled=false}
                });
            };
            var saveBtn = document.createElement("button");
            saveBtn.textContent = "\u{1F4BE}";
            saveBtn.style.cssText = "font:11px sans-serif;padding:1px 6px;border:1px solid #2563eb;border-radius:4px;cursor:pointer;color:#fff;background:#2563eb;line-height:1.5";
            saveBtn.onclick = function(e) {
                e.stopPropagation(); saveBtn.textContent = "\u2026";
                GM_xmlhttpRequest({method:"POST", url:BASE+"/venice", headers:{"Content-Type":"application/json"}, data:JSON.stringify({code:code, lang:lang, action:"save", cwd:PROJECT}), timeout:10000,
                    onload:function(){saveBtn.textContent="\u2713";setTimeout(function(){saveBtn.textContent="\u{1F4BE}"},1500)},
                    onerror:function(){saveBtn.textContent="\u{1F4BE}"}
                });
            };
            var copyBtn = document.createElement("button");
            copyBtn.textContent = "\u{1F4CB}";
            copyBtn.style.cssText = "font:11px sans-serif;padding:1px 6px;border:1px solid #6b7280;border-radius:4px;cursor:pointer;color:#fff;background:#6b7280;line-height:1.5";
            copyBtn.onclick = function(e) { e.stopPropagation(); navigator.clipboard.writeText(code).then(function(){copyBtn.textContent="\u2713";setTimeout(function(){copyBtn.textContent="\u{1F4CB}"},1200)}); };
            bar.appendChild(cb); bar.appendChild(runBtn); bar.appendChild(saveBtn); bar.appendChild(copyBtn);
            pre.parentNode.insertBefore(bar, pre.nextSibling);
        }

        function updateRunAll() {
            var count = 0; for (var k in checked) { if (checked[k]) count++; }
            var el = document.getElementById("vcr-runall");
            if (el) { el.textContent = "\u25B6\u25B6 Run " + count; el.style.display = count > 0 ? "block" : "none"; }
        }

        function runChecked() {
            var blocks = []; for (var k in checked) { if (checked[k]) blocks.push(checked[k]); }
            if (blocks.length === 0) return;
            var el = document.getElementById("vcr-runall");
            el.textContent = "\u29D6 " + blocks.length + "...";
            el.onclick = null; // disable click while running
            // Add cancel option: click again to abort
            var abort = false;
            el.onclick = function() { abort = true; el.textContent = "\u2717 Cancelling..."; };
            runNext(blocks, 0, [], function() { abort = true; });
        }

        function runNext(blocks, idx, results, abortFn) {
            if (idx >= blocks.length) return showBatchOutput(results, blocks.length);
            if (abortFn && abortFn()) {
                console.log("VCR: batch aborted");
                return showBatchOutput(results, blocks.length);
            }
            var block = blocks[idx];
            console.log("VCR: running "+(idx+1)+"/"+blocks.length);
            var startTime = Date.now();
            GM_xmlhttpRequest({method:"POST", url:BASE+"/venice", headers:{"Content-Type":"application/json"}, data:JSON.stringify({code:block.code, lang:block.lang, action:"run", cwd:PROJECT}), timeout:30000,
                onload:function(r){
                    var elapsed = ((Date.now() - startTime)/1000).toFixed(1);
                    try{var d=JSON.parse(r.responseText);if(r.status===200){results.push({code:block.code,exit:d.exit_code,stdout:d.stdout||"",stderr:d.stderr||""});if(d.project){PROJECT=d.project;var b=document.getElementById("vcr-badge");if(b)b.textContent="VCR: "+d.project.split("/").pop()}}else results.push({code:block.code,exit:-1,stdout:"",stderr:"HTTP "+r.status})}catch(e){results.push({code:block.code,exit:-1,stdout:"",stderr:"parse error"})}
                    console.log("VCR: block "+(idx+1)+" done in "+elapsed+"s");
                    document.getElementById("vcr-runall").textContent = "\u29D6 "+(idx+1)+"/"+blocks.length;
                    setTimeout(function(){runNext(blocks,idx+1,results,abortFn)},200);
                },
                onerror:function(){console.log("VCR: block "+(idx+1)+" failed (offline)");results.push({code:block.code,exit:-1,stdout:"",stderr:"offline"});setTimeout(function(){runNext(blocks,idx+1,results,abortFn)},200)},
                ontimeout:function(){console.log("VCR: block "+(idx+1)+" timed out");results.push({code:block.code,exit:-1,stdout:"",stderr:"timeout"});setTimeout(function(){runNext(blocks,idx+1,results,abortFn)},200)}
            });
        }

        function showBatchOutput(results, total) {
            var lines = [];
            for (var i=0;i<results.length;i++){var r=results[i];lines.push("=== Block "+(i+1)+"/"+total+" === exit="+r.exit);if(r.stdout)lines.push(r.stdout);if(r.stderr)lines.push("--- stderr ---\n"+r.stderr);lines.push("");}
            var text = lines.join("\n");
            var bg = document.createElement("div"); bg.style.cssText="position:fixed;inset:0;z-index:999999;background:rgba(0,0,0,0.7);display:flex;align-items:center;justify-content:center";
            var p = document.createElement("div"); p.style.cssText="background:#111827;color:#e5e7eb;border-radius:10px;padding:16px;max-width:750px;max-height:85vh;width:92%;overflow:auto;font:12px monospace;box-shadow:0 8px 40px rgba(0,0,0,0.6)";
            var ok=true;for(var j=0;j<results.length;j++){if(results[j].exit!==0){ok=false;break}}
            var st=ok?"\u2713 All "+total+" passed":"\u2717 "+results.filter(function(r){return r.exit!==0}).length+"/"+total+" failed";
            p.innerHTML='<div style="display:flex;justify-content:space-between;margin-bottom:10px"><span style="color:'+(ok?"#4ade80":"#f87171")+';font-weight:bold">'+st+'</span><div style="display:flex;gap:5px"><button id="vcrbc" style="background:none;border:1px solid #6b7280;color:#9ca3af;border-radius:4px;padding:2px 10px;cursor:pointer;font:12px sans-serif">\u{1F4CB} Copy</button><button id="vcrbs" style="background:none;border:1px solid #2563eb;color:#60a5fa;border-radius:4px;padding:2px 10px;cursor:pointer;font:12px sans-serif">\u{1F4E4} Send All</button><button id="vcrbc2" style="background:none;border:1px solid #4b5563;color:#9ca3af;border-radius:4px;padding:2px 10px;cursor:pointer;font:12px sans-serif">Close</button></div></div><pre style="margin:0;white-space:pre-wrap">'+text+"</pre>";
            bg.appendChild(p);document.body.appendChild(bg);
            document.getElementById("vcrbc2").onclick=function(){bg.remove()};
            document.getElementById("vcrbc").onclick=function(){navigator.clipboard.writeText(text)};
            document.getElementById("vcrbs").onclick=function(){pasteAndSend(text);bg.remove()};
            // Auto-send when auto-run is on
            // Clear all checkboxes for next cycle
            var allCbs = document.querySelectorAll(".vcr-bar input[type=checkbox]");
            for (var ci = 0; ci < allCbs.length; ci++) { allCbs[ci].checked = false; }
            for (var ck in checked) { delete checked[ck]; }
            updateRunAll();

            if (autoRun) {
                setTimeout(function() {
                    pasteAndSend(text);
                    bg.remove();
                    waitForResponseThenRun();
                }, 1000);
            }
            bg.onclick=function(e){if(e.target===bg)bg.remove()};
            var el=document.getElementById("vcr-runall");if(el){el.textContent="\u25B6\u25B6 Run 0";el.style.display="none"}
        }

        // Send to chat — paste into DOM and trigger React's onKeyDown with Enter
        function pasteAndSend(text) {
            pasteToDOM(text);
        }

        function pasteToDOM(text) {
            var input = document.querySelector("textarea:not([hidden]), div[contenteditable=true][role=textbox]");
            if (!input) return;
            input.focus();
            var tag = input.tagName.toLowerCase();
            // Find React props on the element
            var reactProps = null;
            try {
                var allKeys = Object.getOwnPropertyNames(input);
                for (var vi = 0; vi < allKeys.length; vi++) {
                    if (allKeys[vi].indexOf("__reactProps") === 0) {
                        reactProps = input[allKeys[vi]];
                        break;
                    }
                }
            } catch(e) {}

            if (tag === "textarea" || tag === "input") {
                var newVal = input.value + (input.value.trim() ? "\n\n" : "") + text;
                // Update React state by calling onChange with a synthetic event
                if (reactProps && reactProps.onChange) {
                    reactProps.onChange({target: {value: newVal}});
                } else {
                    input.value = newVal;
                    input.dispatchEvent(new Event("input", {bubbles:true}));
                    input.dispatchEvent(new Event("change", {bubbles:true}));
                }
                // Wait for React to re-render (mic→send swap), then click the button
                setTimeout(function() {
                    // Walk up from input to find the toolbar buttons
                    var walk = input;
                    for (var w = 0; w < 10; w++) {
                        walk = walk.parentElement;
                        if (!walk) break;
                        var btns = walk.querySelectorAll("button");
                        // Pick the rightmost visible, enabled button (should be send now)
                        for (var b = btns.length - 1; b >= 0; b--) {
                            var btn = btns[b];
                            if (btn.offsetWidth > 0 && btn.offsetHeight > 0 && !btn.disabled) {
                                btn.click();
                                console.log("VCR: clicked send button");
                                return;
                            }
                        }
                    }
                    console.log("VCR: no button found");
                }, 500);
            } else {
                // Contenteditable: use execCommand (trusted by browser)
                var sel = window.getSelection();
                var range = document.createRange();
                range.selectNodeContents(input);
                range.collapse(false);
                sel.removeAllRanges();
                sel.addRange(range);
                if (input.textContent.trim()) document.execCommand("insertText", false, "\n\n");
                document.execCommand("insertText", false, text);
                // Try React onKeyDown for contenteditable
                if (reactProps && reactProps.onKeyDown) {
                    setTimeout(function() {
                        reactProps.onKeyDown({key:"Enter", shiftKey:false, preventDefault:function(){}});
                    }, 50);
                }
            }
        }

        function showOutput(out, err, code) {
            var text = (out||"")+(err?"\n--- stderr ---\n"+err:"")||"(no output)";
            var bg=document.createElement("div");bg.style.cssText="position:fixed;inset:0;z-index:999999;background:rgba(0,0,0,0.7);display:flex;align-items:center;justify-content:center";
            var p=document.createElement("div");p.style.cssText="background:#111827;color:#e5e7eb;border-radius:10px;padding:16px;max-width:700px;max-height:80vh;width:90%;overflow:auto;font:13px monospace;box-shadow:0 8px 40px rgba(0,0,0,0.6)";
            var c=code===0?"#4ade80":"#f87171";
            p.innerHTML='<div style="display:flex;justify-content:space-between;margin-bottom:10px"><span style="color:'+c+';font-weight:bold">'+(code===0?"\u2713 Exit 0":"\u2717 Exit "+code)+'</span><div style="display:flex;gap:5px"><button id="vcrco" style="background:none;border:1px solid #6b7280;color:#9ca3af;border-radius:4px;padding:2px 10px;cursor:pointer;font:12px sans-serif">\u{1F4CB} Copy</button><button id="vcrse" style="background:none;border:1px solid #2563eb;color:#60a5fa;border-radius:4px;padding:2px 10px;cursor:pointer;font:12px sans-serif">\u{1F4E4} Send</button><button id="vcrc" style="background:none;border:1px solid #4b5563;color:#9ca3af;border-radius:4px;padding:2px 10px;cursor:pointer;font:12px sans-serif">Close</button></div></div><pre style="margin:0;white-space:pre-wrap">'+text+"</pre>";
            bg.appendChild(p);document.body.appendChild(bg);
            document.getElementById("vcrc").onclick=function(){bg.remove()};
            document.getElementById("vcrco").onclick=function(){navigator.clipboard.writeText(text)};
            document.getElementById("vcrse").onclick=function(){pasteAndSend(text);bg.remove()};
            bg.onclick=function(e){if(e.target===bg)bg.remove()};
        }

        // Scan for code blocks — Venice uses div.codeblock > div.header + pre
        function scanForCode() {
            var count = 0;
            // Strategy 1: find all pre elements (inside codeblock divs or bare)
            var pres = document.querySelectorAll("pre");
            for (var i = 0; i < pres.length; i++) {
                if (!pres[i].getAttribute("data-vcr")) {
                    processPre(pres[i]);
                    pres[i].setAttribute("data-vcr", "1");
                    count++;
                }
            }
            // Strategy 2: find codeblock divs and look for pre inside
            var cbs = document.querySelectorAll("[class*=codeblock], [class*=code-block]");
            for (var j = 0; j < cbs.length; j++) {
                var pre = cbs[j].querySelector("pre");
                if (pre && !pre.getAttribute("data-vcr")) {
                    processPre(pre);
                    pre.setAttribute("data-vcr", "1");
                    count++;
                }
            }
            if (count > 0) console.log("VCR found: " + count + " code blocks");
            return count > 0;
        }

        // Initial scan + periodic re-scans (Venice loads content async)
        scanForCode();
        setInterval(scanForCode, 2000);

        var obs = new MutationObserver(function(){
            var hadNew = scanForCode();
            if (hadNew && autoRun) scheduleAutoRun();
        });
        obs.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:["class"]});
    }
})();