// language switch: AR / EN. Elements with data-l="ar" or data-l="en" show per language.
(function(){
  var KEY="pf-lang";
  function set(l){document.documentElement.lang=l;document.documentElement.dir=l==="ar"?"rtl":"ltr";try{localStorage.setItem(KEY,l)}catch(e){}
    var b=document.getElementById("langbtn");if(b)b.textContent=l==="ar"?"EN":"عربي";
    document.dispatchEvent(new CustomEvent("langchange",{detail:l}))}
  var s="ar";try{s=localStorage.getItem(KEY)||"ar"}catch(e){}
  window.LANG=function(){return document.documentElement.lang};
  window.t=function(o){return o&&typeof o==="object"?(o[window.LANG()]||o.en):o};
  document.addEventListener("DOMContentLoaded",function(){
    var b=document.getElementById("langbtn");if(b)b.onclick=function(){set(window.LANG()==="ar"?"en":"ar")};set(s)});
})();
