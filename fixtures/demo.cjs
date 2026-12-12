(function (root) {
  'use strict';
  const purposes = ['办公效率', '视觉创作', '编程开发', '知识学习', '声音与视频', '灵感资源'];
  const forms = ['网站', '开源项目', '桌面应用', '浏览器扩展', 'Skill', 'API / MCP'];
  const screenshots = {'https://www.notion.so/':'assets/notion.jpg','https://code.visualstudio.com/':'assets/vscode.jpg','https://excalidraw.com/':'assets/excalidraw.jpg'};
  const seeds = [
    ['Notion', '把笔记、文档与项目整理在同一个工作空间。', 'https://www.notion.so/', 0, 0, '笔记,协作'],
    ['Figma', '在浏览器里完成界面设计与团队协作。', 'https://www.figma.com/', 1, 0, '设计,原型'],
    ['Visual Studio Code', '轻量而强大的代码编辑器，让开发更顺手。', 'https://code.visualstudio.com/', 2, 2, '代码,编辑器'],
    ['Obsidian', '用双向链接串联想法，建立自己的知识网络。', 'https://obsidian.md/', 3, 2, '笔记,知识库'],
    ['剪映', '轻松剪辑视频，为好想法配上画面和声音。', 'https://www.capcut.com/', 4, 2, '视频,剪辑'],
    ['Unsplash', '发现来自全球创作者的摄影作品与视觉灵感。', 'https://unsplash.com/', 5, 0, '图片,灵感'],
    ['Canva', '从演示文稿到海报，快速把想法变成设计。', 'https://www.canva.com/', 0, 0, 'PPT,设计'],
    ['Excalidraw', '用手绘风格的白板，把复杂思路画清楚。', 'https://excalidraw.com/', 1, 1, '白板,开源'],
    ['GitHub', '发现开源项目，与开发者一起构建软件。', 'https://github.com/', 2, 0, '开源,代码'],
    ['Anki', '通过间隔重复，把重要知识记得更牢。', 'https://apps.ankiweb.net/', 3, 2, '学习,记忆'],
    ['Audacity', '录制、剪辑和处理音频的开源工具。', 'https://www.audacityteam.org/', 4, 1, '音频,开源'],
    ['Are.na', '把图像、文字与链接收进自己的灵感频道。', 'https://www.are.na/', 5, 0, '收藏,灵感'],
    ['Raycast', '从一个入口启动应用、搜索文件与执行工作流。', 'https://www.raycast.com/', 0, 2, '搜索,效率'],
    ['Penpot', '面向设计与开发协作的开源设计平台。', 'https://penpot.app/', 1, 1, '设计,开源'],
    ['React', '通过组件构建交互式用户界面。', 'https://react.dev/', 2, 1, 'JavaScript,代码'],
    ['Zotero', '收集、整理并引用你的研究资料。', 'https://www.zotero.org/', 3, 2, '文献,研究'],
    ['OBS Studio', '免费开源的录屏与直播工具。', 'https://obsproject.com/', 4, 2, '视频,录屏'],
    ['Coolors', '探索配色方案，为下一个作品找到颜色。', 'https://coolors.co/', 5, 0, '配色,设计'],
    ['uBlock Origin', '在浏览器里过滤干扰，专注正在阅读的内容。', 'https://github.com/gorhill/uBlock', 0, 3, '浏览器,开源'],
    ['Blender', '使用开源三维工具完成建模、渲染与动画。', 'https://www.blender.org/', 1, 2, '3D,开源'],
    ['Claude Skills 示例', '为智能体组织可重复使用的工作流程。', 'https://github.com/anthropics/skills', 2, 4, 'AI,Skill'],
    ['Wikipedia', '从开放的百科资料开始探索新知识。', 'https://www.wikipedia.org/', 3, 0, '知识,百科'],
    ['FFmpeg', '用命令行转换、录制和处理音视频。', 'https://ffmpeg.org/', 4, 1, '视频,音频'],
    ['Model Context Protocol', '通过开放协议连接模型与工具数据。', 'https://modelcontextprotocol.io/', 2, 5, 'AI,MCP']
  ];
  function data() {
    return Array.from({length:5000}, (_, i) => {
      const s = seeds[i % seeds.length];
      return {id:i+1, name:s[0]+(i<24?'':` · 示例 ${i+1}`), description:s[1], url:s[2], purpose:purposes[s[3]], form:forms[s[4]], tags:s[5].split(','), public:i<24 || i%10!==0, stars:(i*137)%10000, created:1795593600000-i*60000, screenshot:''};
    });
  }
  module.exports = {data, screenshots, purposes, forms};
})();
