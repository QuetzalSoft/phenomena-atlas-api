import { Module } from "@nestjs/common";
import { CATEGORY_REPOSITORY } from "./category.di-tokens.js";
import { CreateCategoryHttpController } from "./commands/create-category/create-category.http.controller.js";
import { CreateCategoryService } from "./commands/create-category/create-category.service.js";
import { DeleteCategoryHttpController } from "./commands/delete-category/delete-category.http.controller.js";
import { DeleteCategoryService } from "./commands/delete-category/delete-category.service.js";
import { UpdateCategoryHttpController } from "./commands/update-category/update-category.http.controller.js";
import { UpdateCategoryService } from "./commands/update-category/update-category.service.js";
import { CategoryReader } from "./database/category.reader.js";
import { CategoryRepository } from "./database/category.repository.js";
import { GetCategoryQueryHandler } from "./queries/get-category/get-category.query-handler.js";
import { ListCategoriesHttpController } from "./queries/list-categories/list-categories.http.controller.js";
import { ListCategoriesQueryHandler } from "./queries/list-categories/list-categories.query-handler.js";

@Module({
  controllers: [ListCategoriesHttpController, CreateCategoryHttpController, UpdateCategoryHttpController, DeleteCategoryHttpController],
  providers: [
    { provide: CATEGORY_REPOSITORY, useClass: CategoryRepository },
    ListCategoriesQueryHandler,
    GetCategoryQueryHandler,
    CreateCategoryService,
    UpdateCategoryService,
    DeleteCategoryService,
    CategoryReader,
  ],
  exports: [CategoryReader],
})
export class CategoryModule {}
