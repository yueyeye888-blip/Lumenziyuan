"use client";

import { useEffect, useRef, useState } from "react";

type EsimView = "history"|"numberEsims";
function readEsimView():EsimView|null {
  const url=new URL(location.href);
  const value=url.searchParams.get("esim");
  if(value==="estonia" || url.hash==="#gg-lines") return "numberEsims";
  if(value==="data") return "history";
  return null;
}

export function useEsimNavigation(view:string, show:(next:EsimView|"store"|"purchases")=>void) {
  // Old order links used the #gg-lines anchor inside the market.
  const viewRef=useRef(view);
  viewRef.current=view;
  const mounted=useRef(false);
  useEffect(()=>{
    const update=(event?:PopStateEvent)=>{
      const next=readEsimView();
      if(next) show(next);
      else if(event && (viewRef.current==="numberEsims" || viewRef.current==="history")) {
        show(event.state?.lumenPurchases?"purchases":"store");
      }
    };
    update();
    window.addEventListener("popstate",update);
    return ()=>window.removeEventListener("popstate",update);
  },[show]);
  useEffect(()=>{
    if(!mounted.current) { mounted.current=true;return; }
    if(view==="numberEsims" || view==="history" || !readEsimView()) return;
    const url=new URL(location.href);
    url.searchParams.delete("esim");
    if(url.hash==="#gg-lines") url.hash="";
    history.replaceState(history.state,"",url);
  },[view]);
  return (next:EsimView)=>{
    const url=new URL(location.href);
    if(view==="purchases") history.replaceState({...history.state,lumenPurchases:true},"",url);
    url.searchParams.delete("market");
    url.searchParams.set("esim",next==="numberEsims"?"estonia":"data");
    if(url.hash.startsWith("#gg-"))url.hash="";
    if(url.href!==location.href)history.pushState({...history.state,lumenPurchases:false},"",url);
    show(next);
    window.scrollTo(0,0);
  };
}

export function SimIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 9 11 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z"/><rect x="8.5" y="10.5" width="7" height="7" rx="1.5"/><path d="M12 11v6M9 14h6"/>
  </svg>;
}

export function EsimTabs({numbers,open,orders}:{numbers:boolean;open:(next:EsimView)=>void;orders:()=>void}) {
  return <div className="gg-manager-tabs">
    <div role="group" aria-label="eSIM">
      <button type="button" aria-pressed={!numbers} onClick={()=>open("history")}>eSIM 流量卡</button>
      <button type="button" aria-pressed={numbers} onClick={()=>open("numberEsims")}>爱沙尼亚手机号</button>
    </div>
    <button type="button" onClick={orders}>返回我的购买</button>
  </div>;
}

export type NumberSearch = {value:string;set:(s:string)=>void};
export function useNumberSearch(view:string,market?:string) {
  const scope=view==="numberEsims"?"lines":view==="store" && market==="estonia-mobile"?"rates":"";
  const [value,set]=useState("");
  useEffect(()=>set(""),[scope]);
  return {value,set,scope};
}
