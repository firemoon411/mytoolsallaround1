/**
 * 模块与功能注册表
 *
 * 新增功能时，在对应模块的 tools 数组里加一项：
 *   {
 *     id: 'image-compress',      // 唯一标识，会成为网址的一部分：#/image/image-compress
 *     name: '图片压缩',
 *     desc: '把图片压缩到更小体积',
 *     render(container) { ... }   // 在 container 里渲染这个功能的界面
 *   }
 *
 * 新增模块时，在 MODULES 数组里加一项即可，导航会自动出现。
 */
const MODULES = [
  {
    id: 'image',
    name: '图片处理',
    icon: '🖼️',
    desc: '图片裁剪、去除背景、去除水印、调色、曲线、切割、拼接、头像制作、加边框、胶卷质感、高清修复、模糊等',
    tools: []
  }
];
