import {type BaseWindow,nativeTheme} from 'electron';
import {release} from 'node:os';
import {supportsDcomp,supportsGlass} from './glass';

export type GlassMaterial='acrylic'|'mica'|'tabbed'|'auto';
export type GlassEngine='dcomp'|'acrylic'|'css';

export const available=()=>supportsGlass(process.platform,release(),nativeTheme.prefersReducedTransparency,nativeTheme.shouldUseHighContrastColors);

export const dcompAvailable=(helperPresent=true)=>
 helperPresent&&supportsDcomp(process.platform,release(),nativeTheme.prefersReducedTransparency,nativeTheme.shouldUseHighContrastColors,process.env.GEMINI_PET_DISABLE_DCOMP==='1');

export const detectGlassEngine=(dcompReady:boolean):GlassEngine=>dcompReady?'dcomp':available()?'acrylic':'css';

export function applyGlass(window:BaseWindow,material:GlassMaterial='acrylic'):GlassMaterial|'css'{
 if(!available())return 'css';
 try{
  window.setBackgroundMaterial(material);
  window.setBackgroundColor('#00000000');
  return material;
 }catch{
  try{window.setBackgroundMaterial('none');}catch{}
  return 'css';
 }
}
